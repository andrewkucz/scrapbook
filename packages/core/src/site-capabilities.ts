/**
 * Site capabilities (ADR 0035): versioned, tested operations on a site, exposed as actions
 * (`site:<provider>:<key>`) through the site's `ActionProvider`.
 *
 * - Versions live in `site_capability_versions`: draft → tested → active → retired, at most one
 *   active per key. A read is tested by running it live; a write only when the person confirms.
 * - `http` capabilities run on the hub with the account's session (cookies the site rotates are
 *   kept, requests are paced per site). `browser` ones run in the bridge with the session
 *   restored.
 * - Every run checks its output against the schema. Drift (a mismatch, a missing prelude value or
 *   page element, a status that used to work) marks the version degraded, with the failing
 *   response's shape for the person and the AI repair.
 */
import {
  type ActionContext,
  type ActionDescriptor,
  type ActionResult,
  type CapabilityRun,
  type Credential,
  type HttpRequest,
  buildCapabilityRequest,
  evaluateMapping,
  executeHttpCapability,
  replayFixture,
  toCurl,
  validateActionInput,
} from "@scrapbook/connectors";
import type { SiteCapability, SiteCapabilityVersion, SiteRun } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import {
  type BrowserStep,
  type CapabilityDefinition,
  type CapabilityFixture,
  type CapabilityIssue,
  capabilityActionId,
  checkCapabilityDomains,
  describeBrowserStep,
  parseCapability,
  renderTemplate,
  withInputDefaults,
} from "@scrapbook/sites/capability";
import { maskBody, shapeOf } from "@scrapbook/sites/capture";
import { detectLoginForm } from "@scrapbook/sites/detect";
import { hostInDomains } from "@scrapbook/sites/domains";
import { BridgeError } from "@scrapbook/sites/protocol";
import { isSensitiveHeader, scrubSecrets } from "@scrapbook/sites/redact";
import type { StorageCookie } from "@scrapbook/sites/snapshot";
import type { FetchFn } from "@scrapbook/signals";
import { and, desc, eq, inArray, max } from "drizzle-orm";

import { AccountCredentialResolver } from "./accounts";
import type { BridgeRegistry } from "./bridges";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import type { WorkspaceScope } from "./scope";
import type { SecretBox } from "./secrets";
import { requireSite, siteConfigOf, siteForProvider } from "./site-sessions";

type ConnectorRow = typeof schema.connectors.$inferSelect;
type VersionRow = typeof schema.siteCapabilityVersions.$inferSelect;

export type CapabilityDeps = {
  box: SecretBox;
  bridges?: BridgeRegistry | null;
  fetch?: FetchFn;
  /** Least time between two requests to one site (default 1 s). */
  paceMs?: number;
};

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------- Validation ----------

function schemaIssues(def: CapabilityDefinition): CapabilityIssue[] {
  const issues: CapabilityIssue[] = [];
  for (const which of ["input", "output"] as const) {
    try {
      validateActionInput(def[which], which === "input" ? {} : null);
    } catch (e) {
      issues.push({ path: which, message: `Not a usable JSON Schema: ${errorText(e)}` });
    }
  }
  return issues;
}

/** Problems with a definition: its schema, its domains, its JSON Schemas. */
export function capabilityIssues(value: unknown, domains: string[]): CapabilityIssue[] {
  const parsed = parseCapability(value);
  if (!parsed.ok) return parsed.issues;
  return [
    ...checkCapabilityDomains(parsed.definition, domains),
    ...schemaIssues(parsed.definition),
  ];
}

/** Fixtures that no longer replay (an edit changed what a recorded response maps to). */
export async function fixtureIssues(
  def: CapabilityDefinition,
  domains: string[],
): Promise<CapabilityIssue[]> {
  const issues: CapabilityIssue[] = [];
  for (const [i, fixture] of (def.fixtures ?? []).entries()) {
    const res = await replayFixture(def, fixture, { domains });
    if (!res.ok) {
      issues.push({
        path: `fixtures.${i}`,
        message: `The recorded run no longer replays: ${res.error}. Fix the definition or remove the fixture.`,
      });
    }
  }
  return issues;
}

function toVersion(row: VersionRow, domains: string[]): SiteCapabilityVersion {
  return {
    id: row.id,
    key: row.key,
    version: row.version,
    status: row.status as SiteCapabilityVersion["status"],
    source: row.source as SiteCapabilityVersion["source"],
    definition: row.definition,
    note: row.note,
    aiCallId: row.aiCallId,
    testedAt: iso(row.testedAt),
    testRunId: row.testRunId,
    health: row.health === "degraded" ? "degraded" : "ok",
    healthError: row.healthError,
    healthShape: row.healthShape ?? null,
    healthAt: iso(row.healthAt),
    lastRunAt: iso(row.lastRunAt),
    lastOkAt: iso(row.lastOkAt),
    issues: capabilityIssues(row.definition, domains),
    createdAt: row.createdAt.toISOString(),
  };
}

// ---------- Versions ----------

export async function listSiteCapabilities(
  scope: WorkspaceScope,
  siteId: string,
): Promise<SiteCapability[]> {
  const site = await requireSite(scope, siteId);
  const { domains } = siteConfigOf(site);
  const rows = await scope.findMany(schema.siteCapabilityVersions, {
    where: eq(schema.siteCapabilityVersions.connectorId, siteId),
    orderBy: desc(schema.siteCapabilityVersions.version),
  });
  const byKey = new Map<string, VersionRow[]>();
  for (const r of rows) byKey.set(r.key, [...(byKey.get(r.key) ?? []), r]);
  return [...byKey.entries()]
    .map(([key, list]) => {
      const active = list.find((v) => v.status === "active") ?? null;
      const shown = active ?? list[0]!;
      const parsed = parseCapability(shown.definition);
      const def = parsed.ok ? parsed.definition : null;
      return {
        key,
        actionId: capabilityActionId(site.provider, key),
        name: def?.name ?? key,
        description: def?.description ?? null,
        effect: def?.effect ?? "read",
        kind: def?.execution.kind ?? "http",
        active: active ? toVersion(active, domains) : null,
        versions: list.map((v) => toVersion(v, domains)),
      } satisfies SiteCapability;
    })
    .toSorted((a, b) => a.key.localeCompare(b.key));
}

/** Saves a definition as the next draft version of its key. Refuses invalid definitions. */
export async function saveCapabilityVersion(
  scope: WorkspaceScope,
  siteId: string,
  input: {
    definition: unknown;
    note?: string | null;
    source?: SiteCapabilityVersion["source"];
    aiCallId?: string | null;
  },
): Promise<SiteCapabilityVersion> {
  const site = await requireSite(scope, siteId);
  const { domains } = siteConfigOf(site);
  const parsed = parseCapability(input.definition);
  const issues = parsed.ok
    ? [
        ...capabilityIssues(input.definition, domains),
        ...(await fixtureIssues(parsed.definition, domains)),
      ]
    : parsed.issues;
  if (issues.length || !parsed.ok) {
    throw new ValidationError(
      `The capability has problems: ${issues.map((i) => `${i.path || "definition"}: ${i.message}`).join("; ")}`,
      issues.map((i) => ({ field: i.path || null, message: i.message })),
    );
  }
  const def = parsed.definition;
  return scope.transaction(async (tx) => {
    const [top] = await tx.db
      .select({ v: max(schema.siteCapabilityVersions.version) })
      .from(schema.siteCapabilityVersions)
      .where(
        tx.where(
          schema.siteCapabilityVersions,
          and(
            eq(schema.siteCapabilityVersions.connectorId, siteId),
            eq(schema.siteCapabilityVersions.key, def.key),
          ),
        ),
      );
    const row = await tx.insert(schema.siteCapabilityVersions, {
      connectorId: siteId,
      key: def.key,
      version: (top?.v ?? 0) + 1,
      status: "draft",
      definition: def as unknown as Record<string, unknown>,
      source: input.source ?? "manual",
      note: input.note ?? null,
      aiCallId: input.aiCallId ?? null,
    });
    return toVersion(row, domains);
  });
}

async function requireVersion(
  scope: WorkspaceScope,
  siteId: string,
  versionId: string,
): Promise<VersionRow> {
  const row = await scope.findById(schema.siteCapabilityVersions, versionId);
  if (!row || row.connectorId !== siteId) throw new NotFoundError("Capability version not found");
  return row;
}

/**
 * Makes a version the active one for its key and retires the previous. Only tested versions,
 * unless forced: the known-good version stays until a replacement has worked.
 */
export async function activateCapabilityVersion(
  scope: WorkspaceScope,
  siteId: string,
  versionId: string,
  opts: { force?: boolean } = {},
): Promise<SiteCapabilityVersion> {
  const site = await requireSite(scope, siteId);
  const row = await requireVersion(scope, siteId, versionId);
  const { domains } = siteConfigOf(site);
  if (capabilityIssues(row.definition, domains).length) {
    throw new ValidationError("Fix the capability's problems before activating it");
  }
  if (row.status === "active") return toVersion(row, domains);
  if (row.status !== "tested" && !opts.force) {
    throw new ValidationError(
      "Test this version first; activate an untested one only if you're sure",
    );
  }
  return scope.transaction(async (tx) => {
    await tx.db
      .update(schema.siteCapabilityVersions)
      .set({ status: "retired", updatedAt: new Date() })
      .where(
        tx.where(
          schema.siteCapabilityVersions,
          and(
            eq(schema.siteCapabilityVersions.connectorId, siteId),
            eq(schema.siteCapabilityVersions.key, row.key),
            eq(schema.siteCapabilityVersions.status, "active"),
          ),
        ),
      );
    const updated = await tx.update(schema.siteCapabilityVersions, versionId, { status: "active" });
    return toVersion(updated!, domains);
  });
}

/** Takes the active version out of use (its action disappears). */
export async function retireCapabilityVersion(
  scope: WorkspaceScope,
  siteId: string,
  versionId: string,
): Promise<SiteCapabilityVersion> {
  const site = await requireSite(scope, siteId);
  const row = await requireVersion(scope, siteId, versionId);
  if (row.status !== "active") throw new ConflictError("Only the active version can be retired");
  const updated = await scope.update(schema.siteCapabilityVersions, versionId, {
    status: "retired",
  });
  return toVersion(updated!, siteConfigOf(site).domains);
}

export async function deleteCapabilityVersion(
  scope: WorkspaceScope,
  siteId: string,
  versionId: string,
): Promise<boolean> {
  const row = await requireVersion(scope, siteId, versionId);
  if (row.status === "active")
    throw new ConflictError("The active version can't be deleted; retire it first");
  await scope.delete(schema.siteCapabilityVersions, versionId);
  return true;
}

/** Active, valid capabilities of a site, parsed. */
export async function activeCapabilities(
  scope: WorkspaceScope,
  site: ConnectorRow,
): Promise<{ row: VersionRow; def: CapabilityDefinition }[]> {
  const rows = await scope.findMany(schema.siteCapabilityVersions, {
    where: and(
      eq(schema.siteCapabilityVersions.connectorId, site.id),
      eq(schema.siteCapabilityVersions.status, "active"),
    ),
  });
  const { domains } = siteConfigOf(site);
  return rows.flatMap((row) => {
    const parsed = parseCapability(row.definition);
    if (!parsed.ok || checkCapabilityDomains(parsed.definition, domains).length) return [];
    return [{ row, def: parsed.definition }];
  });
}

/** Counts per site for the sites list: active capabilities and how many are degraded. */
export async function capabilityCounts(
  scope: WorkspaceScope,
  siteIds: string[],
): Promise<Map<string, { active: number; degraded: number }>> {
  const out = new Map<string, { active: number; degraded: number }>();
  if (!siteIds.length) return out;
  const rows = await scope.findMany(schema.siteCapabilityVersions, {
    where: and(
      inArray(schema.siteCapabilityVersions.connectorId, siteIds),
      eq(schema.siteCapabilityVersions.status, "active"),
    ),
  });
  for (const r of rows) {
    const c = out.get(r.connectorId) ?? { active: 0, degraded: 0 };
    c.active++;
    if (r.health === "degraded") c.degraded++;
    out.set(r.connectorId, c);
  }
  return out;
}

// ---------- Running ----------

const nextAt = new Map<string, number>();

/** Spaces requests to one site at least `ms` apart (in this process). */
async function pace(key: string, ms: number) {
  if (ms <= 0) return;
  const now = Date.now();
  const at = Math.max(now, nextAt.get(key) ?? 0);
  nextAt.set(key, at + ms);
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}

export type CapabilityOutcome = CapabilityRun & {
  /** Browser runs: what the extract steps read. */
  extracted?: Record<string, unknown>;
};

/**
 * Runs a capability once with a credential, keeping rotated cookies and marking the session
 * expired when the site says so. Doesn't record drift: callers do (`recordCapabilityOutcome`).
 */
export async function executeCapability(
  scope: WorkspaceScope,
  site: ConnectorRow,
  def: CapabilityDefinition,
  input: unknown,
  credential: Credential,
  deps: Omit<CapabilityDeps, "box"> & { log?: (message: string) => void; signal?: AbortSignal },
): Promise<CapabilityOutcome> {
  const { domains } = siteConfigOf(site);
  let run: CapabilityOutcome;
  if (def.execution.kind === "http") {
    run = await executeHttpCapability(def, input, credential, {
      domains,
      fetch: deps.fetch,
      signal: deps.signal,
      log: deps.log,
      beforeRequest: () => pace(`${scope.workspaceId}:${site.provider}`, deps.paceMs ?? 1_000),
    });
  } else {
    if (!deps.bridges) {
      run = {
        ok: false,
        error: "Browser capabilities need the bridge, which isn't available here",
        reason: "refused",
        retryable: false,
        responses: [],
        cookies: null,
      };
    } else {
      run = await runBrowserCapability(
        scope.workspaceId,
        deps.bridges,
        domains,
        def,
        input,
        credential,
        deps.log,
      );
    }
  }
  if (credential.type === "session") {
    if (run.cookies) await credential.session?.rotate?.(run.cookies).catch(() => {});
    if (!run.ok && run.reason === "session")
      await credential.session?.expired?.(run.error).catch(() => {});
  }
  return run;
}

/** The reasons that mean the site changed under a capability that worked (ADR 0035 drift). */
function isDrift(run: CapabilityOutcome): boolean {
  if (run.ok) return false;
  if (run.reason === "output" || run.reason === "prelude" || run.reason === "step") return true;
  if (run.reason !== "status" || run.status === undefined) return false;
  // Sign-ins, bot walls, rate limits and outages aren't drift.
  return ![401, 403, 408, 429].includes(run.status) && run.status < 500;
}

function failingShape(run: CapabilityOutcome): unknown {
  if (run.ok) return null;
  if (run.output !== undefined) return shapeOf(run.output);
  const last = run.responses.at(-1);
  if (!last) return null;
  try {
    return { status: last.status, body: shapeOf(JSON.parse(last.body)) };
  } catch {
    return { status: last.status, contentType: last.contentType, bytes: last.body.length };
  }
}

/** Notes a run on its version: when it last ran and worked, and whether it's degraded. */
export async function recordCapabilityOutcome(
  scope: WorkspaceScope,
  row: VersionRow,
  run: CapabilityOutcome,
): Promise<void> {
  const now = new Date();
  if (run.ok) {
    await scope.update(schema.siteCapabilityVersions, row.id, {
      lastRunAt: now,
      lastOkAt: now,
      ...(row.health === "degraded"
        ? { health: "ok", healthError: null, healthShape: null, healthAt: now }
        : {}),
    });
    return;
  }
  // Only something that worked before can drift; a draft that fails is just wrong.
  const worked = !!(row.lastOkAt || row.testedAt);
  if (worked && isDrift(run)) {
    await scope.update(schema.siteCapabilityVersions, row.id, {
      lastRunAt: now,
      health: "degraded",
      healthError: run.error.slice(0, 1_000),
      healthShape: failingShape(run) as Record<string, unknown> | null,
      healthAt: now,
    });
    return;
  }
  await scope.update(schema.siteCapabilityVersions, row.id, { lastRunAt: now });
}

const isOpen = (e: unknown) =>
  !(e instanceof BridgeError && (e.code === "closed" || e.code === "no_session"));

/** Runs a `browser` capability in the bridge, with the session restored. */
async function runBrowserCapability(
  workspaceId: string,
  bridges: BridgeRegistry,
  domains: string[],
  def: CapabilityDefinition,
  rawInput: unknown,
  credential: Credential,
  log?: (message: string) => void,
): Promise<CapabilityOutcome> {
  const ex = def.execution;
  const base = { responses: [], cookies: null as StorageCookie[] | null };
  if (ex.kind !== "browser")
    return {
      ok: false,
      error: "Not a browser capability",
      reason: "refused",
      retryable: false,
      ...base,
    };
  const input = withInputDefaults(def.input, rawInput);
  const issues = validateActionInput(def.input, input);
  if (issues.length) {
    return {
      ok: false,
      error: `The input doesn't fit: ${issues.map((i) => `${i.path || "input"} ${i.message}`).join("; ")}`,
      reason: "input",
      retryable: false,
      ...base,
    };
  }
  const render = (text: string, encode = false) => {
    const r = renderTemplate(text, { input }, { encode });
    if (r.missing.length) throw new Error(`The input has no value for ${r.missing.join(", ")}`);
    return r.text;
  };
  const bridge = bridges.require(workspaceId);
  const state = credential.type === "session" ? credential.session?.state : null;
  const session = `cap-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const extracted: Record<string, unknown> = {};
  let step = "Opening the page";
  try {
    await bridge.command({
      op: "open",
      session,
      domains,
      storageState: state?.storageState ?? null,
      userAgent:
        state?.userAgent ?? (credential.type === "session" ? (credential.userAgent ?? null) : null),
    });
    let nav = await bridge.command({ op: "navigate", session, url: render(ex.url, true) });
    log?.(`Opened ${nav.url}`);
    for (const [i, s] of ex.steps.entries()) {
      step = `Step ${i + 1}: ${describeBrowserStep(s)}`;
      try {
        await runStep(bridge, session, s, render, extracted);
        log?.(step);
      } catch (e) {
        if (!isOpen(e)) throw e;
        if (s.op === "click" && s.optional) {
          log?.(`${step}: not there, skipped`);
          continue;
        }
        throw Object.assign(new Error(`${step} didn't work: ${errorText(e)}`), { step: true });
      }
    }
    const page = await bridge.command({ op: "snapshot", session });
    nav = { ...nav, url: page.url };
    if (!hostInDomains(new URL(page.url).hostname, domains)) {
      return {
        ok: false,
        error: `The workflow ended on ${new URL(page.url).hostname}, off the site: the session may have expired`,
        reason: "session",
        retryable: false,
        ...base,
        extracted,
      };
    }
    // Nothing read, and a sign-in form on the page: the session expired.
    const empty = Object.values(extracted).every((v) => Array.isArray(v) && v.length === 0);
    if (empty && detectLoginForm(page)?.kind === "password") {
      return {
        ok: false,
        error: "The site shows its sign-in page: the session expired; sign in again",
        reason: "session",
        retryable: false,
        ...base,
        extracted,
      };
    }
    let output: unknown;
    try {
      output = await evaluateMapping(ex.output, { extracted, input, url: page.url });
    } catch (e) {
      return {
        ok: false,
        error: `The output mapping failed: ${errorText(e)}`,
        reason: "output",
        retryable: false,
        ...base,
        extracted,
        output: extracted,
      };
    }
    const outIssues = validateActionInput(def.output, output);
    if (outIssues.length) {
      return {
        ok: false,
        error: `The output doesn't match its schema: ${outIssues
          .slice(0, 5)
          .map((x) => `${x.path || "output"} ${x.message}`)
          .join("; ")}`,
        reason: "output",
        retryable: false,
        ...base,
        extracted,
        output,
      };
    }
    let cookies: StorageCookie[] | null = null;
    if (state) {
      const captured = await bridge.command({ op: "storageState", session }).catch(() => null);
      if (
        captured &&
        JSON.stringify(captured.state.cookies) !== JSON.stringify(state.storageState.cookies)
      ) {
        cookies = captured.state.cookies;
      }
    }
    return { ok: true, output, status: null, responses: [], cookies, extracted };
  } catch (e) {
    const stepFailure = (e as { step?: boolean }).step === true;
    return {
      ok: false,
      error: stepFailure ? errorText(e) : `${step}: ${errorText(e)}`,
      reason: stepFailure ? "step" : isOpen(e) ? "network" : "refused",
      retryable: !stepFailure && isOpen(e),
      ...base,
      extracted,
    };
  } finally {
    await bridge.command({ op: "close", session }).catch(() => {});
  }
}

async function runStep(
  bridge: ReturnType<BridgeRegistry["require"]>,
  session: string,
  s: BrowserStep,
  render: (text: string, encode?: boolean) => string,
  extracted: Record<string, unknown>,
) {
  switch (s.op) {
    case "goto":
      await bridge.command({ op: "navigate", session, url: render(s.url, true) });
      return;
    case "click":
      await bridge.command({
        op: "click",
        session,
        target: s.target,
        timeoutMs: s.optional ? 3_000 : undefined,
      });
      return;
    case "fill":
      await bridge.command({ op: "fill", session, target: s.target, value: render(s.value) });
      return;
    case "select":
      await bridge.command({ op: "select", session, target: s.target, value: render(s.value) });
      return;
    case "press":
      await bridge.command({ op: "press", session, key: s.key, target: s.target });
      return;
    case "waitFor":
      await bridge.command({
        op: "waitFor",
        session,
        target: s.target,
        urlIncludes: s.urlIncludes,
        timeoutMs: s.timeoutMs ?? 15_000,
      });
      return;
    case "extract": {
      const res = await bridge.command({
        op: "extract",
        session,
        container: s.container,
        fields: s.fields,
        limit: s.limit,
      });
      extracted[s.name] = res.items;
      return;
    }
  }
}

// ---------- The site's ActionProvider ----------

type Loaded = { row: VersionRow; def: CapabilityDefinition };

function descriptorFor(provider: string, def: CapabilityDefinition): ActionDescriptor {
  const ex = def.execution;
  return {
    id: capabilityActionId(provider, def.key),
    kind: "site",
    provider,
    title: def.name,
    ...(def.description ? { description: def.description } : {}),
    input: def.input,
    output: def.output,
    effect: def.effect,
    ...(ex.kind === "http"
      ? {
          http: {
            method: ex.request.method,
            path: (() => {
              try {
                return new URL(ex.request.url.replace(/\{\{[^}]*\}\}/g, "x")).pathname;
              } catch {
                return ex.request.url;
              }
            })(),
          },
        }
      : {}),
    tags: [ex.kind === "browser" ? "browser" : "http"],
  };
}

/**
 * A site's active capabilities as an `ActionProvider` (ADR 0009): destinations, triggers, the
 * run log and connector health use them like any other action.
 */
export class SiteCapabilityProvider {
  readonly kind = "site" as const;
  private readonly byId: Map<string, Loaded>;

  constructor(
    private readonly scope: WorkspaceScope,
    readonly site: ConnectorRow,
    capabilities: Loaded[],
    private readonly deps: Omit<CapabilityDeps, "box">,
  ) {
    this.byId = new Map(capabilities.map((c) => [capabilityActionId(site.provider, c.def.key), c]));
  }

  async list(): Promise<ActionDescriptor[]> {
    return [...this.byId.values()].map((c) => descriptorFor(this.site.provider, c.def));
  }

  get(actionId: string): ActionDescriptor | undefined {
    const c = this.byId.get(actionId);
    return c ? descriptorFor(this.site.provider, c.def) : undefined;
  }

  /** The request a run would make, for "copy as curl" (session values as placeholders). */
  async buildRequest(
    actionId: string,
    input: unknown,
    credential: Credential,
  ): Promise<{ ok: true; request: HttpRequest } | { ok: false; error: string }> {
    const c = this.byId.get(actionId);
    if (!c) return { ok: false, error: `Unknown action ${actionId}` };
    const placeholder: Credential =
      credential.type === "session"
        ? credential
        : {
            type: "session",
            domains: siteConfigOf(this.site).domains,
            cookies: [],
            cookieHeader: "$SESSION_COOKIES",
            headers: {},
          };
    return buildCapabilityRequest(c.def, input, placeholder);
  }

  async invoke(actionId: string, input: unknown, ctx: ActionContext): Promise<ActionResult> {
    const c = this.byId.get(actionId);
    if (!c) return { ok: false, error: `Unknown action ${actionId}`, retryable: false };
    const run = await executeCapability(this.scope, this.site, c.def, input, ctx.credential, {
      ...this.deps,
      log: (m) => ctx.log(m),
      signal: ctx.signal,
    });
    await recordCapabilityOutcome(this.scope, c.row, run);
    if (!run.ok) {
      return {
        ok: false,
        error: run.error,
        retryable: run.retryable,
        ...(run.status ? { status: run.status } : {}),
      };
    }
    const out = run.output as { id?: unknown; url?: unknown } | null;
    const id = out && typeof out === "object" && !Array.isArray(out) ? out.id : undefined;
    return {
      ok: true,
      output: run.output,
      ...(typeof id === "string" || typeof id === "number"
        ? { ref: { id: String(id), ...(typeof out!.url === "string" ? { url: out!.url } : {}) } }
        : {}),
    };
  }
}

export async function siteCapabilityProvider(
  scope: WorkspaceScope,
  site: ConnectorRow,
  deps: Omit<CapabilityDeps, "box"> = {},
): Promise<SiteCapabilityProvider> {
  return new SiteCapabilityProvider(scope, site, await activeCapabilities(scope, site), deps);
}

// ---------- Direct use (importers, enrichers, agents) ----------

/** The credential a capability runs with: the login account's session, or none. */
async function credentialFor(
  scope: WorkspaceScope,
  site: ConnectorRow,
  accountId: string | null | undefined,
  box: SecretBox,
): Promise<Credential> {
  if (!accountId) return { type: "none" };
  const account = await scope.findById(schema.accounts, accountId);
  if (!account) throw new ValidationError("The account was deleted");
  if (account.provider !== site.provider) {
    throw new ValidationError(
      `Account "${account.label}" is for ${account.provider}, not ${site.name}`,
    );
  }
  return new AccountCredentialResolver(scope, box).resolve({
    workspaceId: scope.workspaceId,
    provider: site.provider,
    accountId,
  });
}

/**
 * Runs a site's active capability by key and returns its output; failures throw a
 * `ValidationError` saying why. Used by site importers, site enrichers and agents.
 */
export async function runSiteCapability(
  scope: WorkspaceScope,
  input: {
    provider: string;
    key: string;
    accountId?: string | null;
    input: unknown;
    effects?: string[];
  },
  deps: CapabilityDeps,
): Promise<unknown> {
  const site = await siteForProvider(scope, input.provider);
  if (!site) throw new ValidationError(`No website uses the key "${input.provider}"`);
  const found = (await activeCapabilities(scope, site)).find((c) => c.def.key === input.key);
  if (!found) {
    throw new ValidationError(
      `${site.name} has no active capability "${input.key}"; test and activate one`,
    );
  }
  if (input.effects && !input.effects.includes(found.def.effect)) {
    throw new ValidationError(
      `"${found.def.name}" is a ${found.def.effect} capability; only ${input.effects.join(" or ")} ones can be used here`,
    );
  }
  const credential = await credentialFor(scope, site, input.accountId, deps.box);
  const run = await executeCapability(scope, site, found.def, input.input, credential, deps);
  await recordCapabilityOutcome(scope, found.row, run);
  if (!run.ok) throw new ValidationError(`${site.name} · ${found.def.name}: ${run.error}`);
  return run.output;
}

// ---------- Testing ----------

/** A fixture from a successful run: responses redacted, session values scrubbed. */
function fixtureFrom(
  def: CapabilityDefinition,
  input: unknown,
  run: Extract<CapabilityOutcome, { ok: true }>,
  credential: Credential,
): CapabilityFixture {
  const secrets =
    credential.type === "session"
      ? [...credential.cookies.map((c) => c.value), ...Object.values(credential.headers)].filter(
          (v) => v.length >= 6,
        )
      : [];
  const scrub = (s: string) => (secrets.length ? scrubSecrets(s, secrets) : s);
  return {
    input: withInputDefaults(def.input, input),
    ...(def.execution.kind === "http"
      ? {
          responses: run.responses.map((r) => ({
            ...r,
            headers: Object.fromEntries(
              Object.entries(r.headers ?? {})
                .filter(([k]) => !isSensitiveHeader(k))
                .map(([k, v]) => [k, scrub(v)]),
            ),
            body: scrub(maskBody(r.body, r.contentType) ?? ""),
          })),
        }
      : { extracted: run.extracted ?? {} }),
    output: run.output,
    recordedAt: new Date().toISOString(),
  };
}

/**
 * Tests a version live with an account and records it as a site run. A run that works and fits
 * its schema makes the version tested, keeps a fixture of it (if it still replays: redaction can
 * change what a mapping reads), and activates it when the key has no active version yet. Writes
 * run only when confirmed: they change real data.
 */
export async function testCapabilityVersion(
  scope: WorkspaceScope,
  input: {
    siteId: string;
    versionId: string;
    accountId?: string | null;
    input: Record<string, unknown>;
    confirm?: boolean;
  },
  deps: CapabilityDeps,
): Promise<SiteRun> {
  const site = await requireSite(scope, input.siteId);
  const row = await requireVersion(scope, site.id, input.versionId);
  const { domains } = siteConfigOf(site);
  const parsed = parseCapability(row.definition);
  const issues = capabilityIssues(row.definition, domains);
  if (!parsed.ok || issues.length) {
    throw new ValidationError(
      `Fix the capability first: ${(parsed.ok ? issues : parsed.issues)[0]!.message}`,
    );
  }
  const def = parsed.definition;
  if (def.effect !== "read" && !input.confirm) {
    throw new ValidationError(
      `"${def.name}" is a ${def.effect} capability: a test changes real data on ${site.name}. Confirm to run it.`,
    );
  }
  const credential = await credentialFor(scope, site, input.accountId, deps.box);
  const log: { at: string; level: "info" | "warn" | "error"; message: string }[] = [];
  const note = (message: string, level: "info" | "warn" | "error" = "info") =>
    log.push({ at: new Date().toISOString(), level, message: message.slice(0, 1_000) });
  const runRow = await scope.insert(schema.siteRuns, {
    connectorId: site.id,
    kind: "test",
    accountId: input.accountId ?? null,
    capabilityVersionId: row.id,
    status: "running",
    startedAt: new Date(),
    observations: { key: def.key, version: row.version, input: input.input },
  });
  note(
    `Testing ${def.key} v${row.version}${def.effect === "read" ? "" : ` (${def.effect}, confirmed)`}`,
  );
  const run = await executeCapability(scope, site, def, input.input, credential, {
    ...deps,
    log: (m) => note(m),
  });
  if (row.status === "active") await recordCapabilityOutcome(scope, row, run);
  const preview = (v: unknown) => {
    const text = JSON.stringify(v ?? null);
    return text.length > 20_000 ? { truncated: true, shape: shapeOf(v) } : v;
  };
  const observations: Record<string, unknown> = {
    key: def.key,
    version: row.version,
    input: input.input,
    statuses: run.responses.map((r) => `${r.method} ${r.url} → ${r.status}`),
    ...(run.ok
      ? { output: preview(run.output) }
      : { reason: run.reason, shape: failingShape(run) }),
  };
  if (!run.ok) {
    note(run.error, "error");
    await scope.update(schema.siteRuns, runRow.id, {
      status: "failed",
      error: run.error,
      log,
      observations,
      finishedAt: new Date(),
    });
    return toTestRun(scope, runRow.id);
  }
  const fixture = fixtureFrom(def, input.input, run, credential);
  const replay = await replayFixture(def, fixture, { domains });
  const fixtures = replay.ok
    ? [fixture, ...(def.fixtures ?? [])].slice(0, 3)
    : (def.fixtures ?? []);
  note(
    replay.ok
      ? "It worked and fits its schema; the redacted response is kept as a fixture"
      : `It worked, but the redacted response doesn't replay (${replay.error}); no fixture kept`,
    replay.ok ? "info" : "warn",
  );
  await scope.update(schema.siteCapabilityVersions, row.id, {
    definition: { ...row.definition, fixtures } as Record<string, unknown>,
    testedAt: new Date(),
    testRunId: runRow.id,
    lastRunAt: new Date(),
    lastOkAt: new Date(),
    health: "ok",
    healthError: null,
    healthShape: null,
    ...(row.status === "draft" || row.status === "retired" ? { status: "tested" } : {}),
  });
  const [active] = await scope.findMany(schema.siteCapabilityVersions, {
    where: and(
      eq(schema.siteCapabilityVersions.connectorId, site.id),
      eq(schema.siteCapabilityVersions.key, row.key),
      eq(schema.siteCapabilityVersions.status, "active"),
    ),
  });
  if (!active) {
    await activateCapabilityVersion(scope, site.id, row.id);
    note(`v${row.version} is now the active version of ${def.key}`);
  }
  await scope.update(schema.siteRuns, runRow.id, {
    status: "succeeded",
    log,
    observations,
    finishedAt: new Date(),
  });
  return toTestRun(scope, runRow.id);
}

async function toTestRun(scope: WorkspaceScope, runId: string): Promise<SiteRun> {
  const { getSiteRun } = await import("./sites");
  return getSiteRun(scope, runId);
}

/** "Copy as curl" for a version: session cookies and prelude values as shell variables. */
export async function capabilityCurl(
  scope: WorkspaceScope,
  input: { siteId: string; versionId: string; input: Record<string, unknown> },
): Promise<{ curl: string | null; error: string | null }> {
  const site = await requireSite(scope, input.siteId);
  const row = await requireVersion(scope, site.id, input.versionId);
  const parsed = parseCapability(row.definition);
  if (!parsed.ok) return { curl: null, error: parsed.issues[0]!.message };
  const built = await buildCapabilityRequest(parsed.definition, input.input, {
    type: "session",
    domains: siteConfigOf(site).domains,
    cookies: [],
    cookieHeader: "$SESSION_COOKIES",
    headers: {},
  });
  return built.ok
    ? { curl: toCurl(built.request), error: null }
    : { curl: null, error: built.error };
}
