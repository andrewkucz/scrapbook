/**
 * Sites (ADR 0033): connectors of kind `site`. A site is a start URL and a set of domains, with
 * versioned sign-in definitions (`site_auth_versions`), sessions per login account
 * (`site_sessions`) and a log of inspections and sign-ins (`site_runs`).
 *
 * Definitions belong to the workspace like any connector config. One definition serves every
 * login account of the site; accounts and sessions never mix.
 */
import type {
  Site,
  SiteAccount,
  SiteAuthVersion,
  SiteRun,
  SiteRunSummary,
  SiteSession,
} from "@scrapbook/contract";
import { type Database, schema } from "@scrapbook/db";
import { toKey } from "@scrapbook/fields";
import {
  type AuthDefinition,
  type DefinitionIssue,
  checkDefinitionDomains,
  parseDefinition,
} from "@scrapbook/sites/definition";
import {
  domainFromUrl,
  hostInDomains,
  normalizeDomain,
  urlInDomains,
} from "@scrapbook/sites/domains";
import type { FetchFn } from "@scrapbook/signals";
import { and, asc, desc, eq, inArray, lt, max, or, sql } from "drizzle-orm";

import { listAccounts } from "./accounts";
import type { BridgeRegistry } from "./bridges";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import type { JobRuntime } from "./jobs";
import { WorkspaceScope } from "./scope";
import type { SecretBox } from "./secrets";
import { capabilityCounts } from "./site-capabilities";
import {
  type CheckOutcome,
  type SessionState,
  activeDefinition,
  expiryHint,
  httpSessionCheck,
  requireSite,
  sessionHeaders,
  siteConfigOf,
} from "./site-sessions";

type ConnectorRow = typeof schema.connectors.$inferSelect;
type VersionRow = typeof schema.siteAuthVersions.$inferSelect;
type SessionRow = typeof schema.siteSessions.$inferSelect;
type RunRow = typeof schema.siteRuns.$inferSelect;

export const SITE_RUN_JOB = "sites.run";
export const ACTIVE_RUN_STATUSES = ["queued", "running", "waiting"] as const;

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

// ---------- Mapping ----------

export function definitionIssues(value: unknown, domains: string[]): DefinitionIssue[] {
  const parsed = parseDefinition(value);
  if (!parsed.ok) return parsed.issues;
  return checkDefinitionDomains(parsed.definition, domains);
}

function toVersion(row: VersionRow, domains: string[]): SiteAuthVersion {
  return {
    id: row.id,
    version: row.version,
    status: row.status as SiteAuthVersion["status"],
    source: row.source as SiteAuthVersion["source"],
    definition: row.definition,
    note: row.note,
    aiCallId: row.aiCallId,
    testedAt: iso(row.testedAt),
    testRunId: row.testRunId,
    issues: definitionIssues(row.definition, domains),
    createdAt: row.createdAt.toISOString(),
  };
}

function toSummary(
  row: RunRow,
  labels: Map<string, string>,
  versions: Map<string, number>,
): SiteRunSummary {
  return {
    id: row.id,
    kind: row.kind as SiteRunSummary["kind"],
    mode: (row.mode as SiteRunSummary["mode"]) ?? null,
    status: row.status as SiteRunSummary["status"],
    waitingFor: row.waitingFor,
    accountId: row.accountId,
    accountLabel: row.accountId ? (labels.get(row.accountId) ?? null) : null,
    authVersion: row.authVersionId ? (versions.get(row.authVersionId) ?? null) : null,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    finishedAt: iso(row.finishedAt),
  };
}

async function runLookups(scope: WorkspaceScope, rows: RunRow[]) {
  const accountIds = [...new Set(rows.map((r) => r.accountId).filter((x): x is string => !!x))];
  const versionIds = [...new Set(rows.map((r) => r.authVersionId).filter((x): x is string => !!x))];
  const [accounts, versions] = await Promise.all([
    accountIds.length
      ? scope.findMany(schema.accounts, { where: inArray(schema.accounts.id, accountIds) })
      : [],
    versionIds.length
      ? scope.findMany(schema.siteAuthVersions, {
          where: inArray(schema.siteAuthVersions.id, versionIds),
        })
      : [],
  ]);
  return {
    labels: new Map(accounts.map((a) => [a.id, a.label])),
    versions: new Map(versions.map((v) => [v.id, v.version])),
  };
}

async function toRun(scope: WorkspaceScope, row: RunRow): Promise<SiteRun> {
  const { labels, versions } = await runLookups(scope, [row]);
  return {
    ...toSummary(row, labels, versions),
    connectorId: row.connectorId,
    authVersionId: row.authVersionId,
    capabilityVersionId: row.capabilityVersionId,
    log: row.log as SiteRun["log"],
    observations: row.observations,
    screenshot: row.screenshot,
    url: row.url,
    startedAt: iso(row.startedAt),
  };
}

function toSession(row: SessionRow, box: SecretBox, versions: Map<string, number>): SiteSession {
  let cookieCount = 0;
  try {
    cookieCount = box.open<SessionState>(row.state).storageState.cookies.length;
  } catch {
    // Unreadable (wrong master key): still listed so it can be forgotten.
  }
  return {
    status: row.status as SiteSession["status"],
    authenticatedAt: row.authenticatedAt.toISOString(),
    checkedAt: iso(row.checkedAt),
    checkError: row.checkError,
    expiresAt: iso(row.expiresAt),
    authVersion: row.authVersionId ? (versions.get(row.authVersionId) ?? null) : null,
    cookieCount,
  };
}

async function toSites(scope: WorkspaceScope, rows: ConnectorRow[]): Promise<Site[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const providers = rows.map((r) => r.provider);
  const [versions, accounts, sessions, lastRuns, capabilities] = await Promise.all([
    scope.findMany(schema.siteAuthVersions, {
      where: inArray(schema.siteAuthVersions.connectorId, ids),
    }),
    scope.findMany(schema.accounts, { where: inArray(schema.accounts.provider, providers) }),
    scope.findMany(schema.siteSessions, { where: inArray(schema.siteSessions.connectorId, ids) }),
    scope.db
      .selectDistinctOn([schema.siteRuns.connectorId])
      .from(schema.siteRuns)
      .where(scope.where(schema.siteRuns, inArray(schema.siteRuns.connectorId, ids)))
      .orderBy(schema.siteRuns.connectorId, desc(schema.siteRuns.createdAt)),
    capabilityCounts(scope, ids),
  ]);
  const { labels, versions: versionNumbers } = await runLookups(scope, lastRuns);
  return rows.map((row) => {
    const config = siteConfigOf(row);
    const mine = versions.filter((v) => v.connectorId === row.id);
    const active = mine.find((v) => v.status === "active");
    const mySessions = sessions.filter((s) => s.connectorId === row.id);
    const last = lastRuns.find((r) => r.connectorId === row.id);
    return {
      id: row.id,
      provider: row.provider,
      name: row.name,
      startUrl: config.startUrl,
      domains: config.domains,
      activeVersion: active ? { id: active.id, version: active.version } : null,
      versionCount: mine.length,
      accountCount: accounts.filter((a) => a.provider === row.provider).length,
      sessions: {
        authenticated: mySessions.filter((s) => s.status === "authenticated").length,
        expired: mySessions.filter((s) => s.status === "expired").length,
        error: mySessions.filter((s) => s.status === "error").length,
      },
      lastRun: last ? toSummary(last, labels, versionNumbers) : null,
      capabilities: capabilities.get(row.id) ?? { active: 0, degraded: 0 },
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

// ---------- Sites ----------

export async function listSites(scope: WorkspaceScope): Promise<Site[]> {
  const rows = await scope.findMany(schema.connectors, {
    where: eq(schema.connectors.kind, "site"),
    orderBy: asc(schema.connectors.name),
  });
  return toSites(scope, rows);
}

export async function getSite(scope: WorkspaceScope, id: string): Promise<Site> {
  const [site] = await toSites(scope, [await requireSite(scope, id)]);
  return site!;
}

function checkStartUrl(url: string) {
  const u = new URL(url);
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw new ValidationError("The start URL must be http(s)", [
      { field: "startUrl", message: "Invalid URL" },
    ]);
  }
}

function cleanDomains(domains: string[] | undefined, startUrl: string): string[] {
  const list = [
    ...new Set((domains?.length ? domains : [domainFromUrl(startUrl)]).map(normalizeDomain)),
  ].filter(Boolean);
  for (const d of list) {
    if (!/^[a-z0-9.-]+$/.test(d) || !d.includes(".")) {
      if (d !== "localhost") {
        throw new ValidationError(`"${d}" isn't a domain`, [
          { field: "domains", message: "Invalid domain" },
        ]);
      }
    }
  }
  return list;
}

export async function createSite(
  scope: WorkspaceScope,
  input: {
    name: string;
    startUrl: string;
    domains?: string[];
    provider?: string;
    definition?: Record<string, unknown>;
  },
): Promise<Site> {
  checkStartUrl(input.startUrl);
  const domains = cleanDomains(input.domains, input.startUrl);
  const provider = input.provider ?? toKey(input.name, "site");
  const clash = await scope.findMany(schema.connectors, {
    where: eq(schema.connectors.provider, provider),
  });
  if (clash.length) throw new ConflictError(`A connector or site with key "${provider}" exists`);
  const row = await scope.insert(schema.connectors, {
    provider,
    kind: "site",
    name: input.name.trim(),
    config: { startUrl: input.startUrl, domains },
  });
  if (input.definition) {
    await saveSiteVersion(scope, row.id, { definition: input.definition, source: "import" });
  }
  return getSite(scope, row.id);
}

export async function updateSite(
  scope: WorkspaceScope,
  id: string,
  input: { name?: string; startUrl?: string; domains?: string[] },
): Promise<Site> {
  const row = await requireSite(scope, id);
  const config = siteConfigOf(row);
  const startUrl = input.startUrl ?? config.startUrl;
  checkStartUrl(startUrl);
  const domains = input.domains ? cleanDomains(input.domains, startUrl) : config.domains;
  await scope.update(schema.connectors, id, {
    ...(input.name ? { name: input.name.trim() } : {}),
    config: { ...row.config, startUrl, domains },
  });
  return getSite(scope, id);
}

export async function deleteSite(scope: WorkspaceScope, id: string): Promise<boolean> {
  await requireSite(scope, id);
  const active = await scope.findMany(schema.siteRuns, {
    where: and(
      eq(schema.siteRuns.connectorId, id),
      inArray(schema.siteRuns.status, [...ACTIVE_RUN_STATUSES]),
    ),
  });
  if (active.length) throw new ConflictError("A run is still going; cancel it first");
  await scope.delete(schema.connectors, id);
  return true;
}

// ---------- Versions ----------

export async function listSiteVersions(
  scope: WorkspaceScope,
  siteId: string,
): Promise<SiteAuthVersion[]> {
  const site = await requireSite(scope, siteId);
  const rows = await scope.findMany(schema.siteAuthVersions, {
    where: eq(schema.siteAuthVersions.connectorId, siteId),
    orderBy: desc(schema.siteAuthVersions.version),
  });
  return rows.map((r) => toVersion(r, siteConfigOf(site).domains));
}

/** Saves a definition as the site's next draft version. Refuses invalid definitions. */
export async function saveSiteVersion(
  scope: WorkspaceScope,
  siteId: string,
  input: {
    definition: unknown;
    note?: string | null;
    source?: SiteAuthVersion["source"];
    aiCallId?: string | null;
  },
): Promise<SiteAuthVersion> {
  const site = await requireSite(scope, siteId);
  const { domains } = siteConfigOf(site);
  const issues = definitionIssues(input.definition, domains);
  if (issues.length) {
    throw new ValidationError(
      `The definition has problems: ${issues.map((i) => `${i.path || "definition"}: ${i.message}`).join("; ")}`,
      issues.map((i) => ({ field: i.path || null, message: i.message })),
    );
  }
  const definition = parseDefinition(input.definition);
  if (!definition.ok) throw new ValidationError("Invalid definition");
  return scope.transaction(async (tx) => {
    const [top] = await tx.db
      .select({ v: max(schema.siteAuthVersions.version) })
      .from(schema.siteAuthVersions)
      .where(tx.where(schema.siteAuthVersions, eq(schema.siteAuthVersions.connectorId, siteId)));
    const row = await tx.insert(schema.siteAuthVersions, {
      connectorId: siteId,
      version: (top?.v ?? 0) + 1,
      status: "draft",
      definition: definition.definition as unknown as Record<string, unknown>,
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
  const row = await scope.findById(schema.siteAuthVersions, versionId);
  if (!row || row.connectorId !== siteId) throw new NotFoundError("Version not found");
  return row;
}

/**
 * Makes a version the active one and retires the previous. Only versions a sign-in succeeded
 * with, unless forced: the known-good version stays until a replacement has worked.
 */
export async function activateSiteVersion(
  scope: WorkspaceScope,
  siteId: string,
  versionId: string,
  opts: { force?: boolean } = {},
): Promise<SiteAuthVersion> {
  const site = await requireSite(scope, siteId);
  const row = await requireVersion(scope, siteId, versionId);
  const { domains } = siteConfigOf(site);
  if (definitionIssues(row.definition, domains).length) {
    throw new ValidationError("Fix the definition's problems before activating it");
  }
  if (row.status === "active") return toVersion(row, domains);
  if (row.status !== "tested" && !opts.force) {
    throw new ValidationError(
      "Sign in with this version first; activate an untested version only if you're sure",
    );
  }
  return scope.transaction(async (tx) => {
    await tx.db
      .update(schema.siteAuthVersions)
      .set({ status: "retired" })
      .where(
        tx.where(
          schema.siteAuthVersions,
          and(
            eq(schema.siteAuthVersions.connectorId, siteId),
            eq(schema.siteAuthVersions.status, "active"),
          ),
        ),
      );
    const updated = await tx.update(schema.siteAuthVersions, versionId, { status: "active" });
    return toVersion(updated!, domains);
  });
}

export async function deleteSiteVersion(
  scope: WorkspaceScope,
  siteId: string,
  versionId: string,
): Promise<boolean> {
  const row = await requireVersion(scope, siteId, versionId);
  if (row.status === "active") throw new ConflictError("The active version can't be deleted");
  await scope.delete(schema.siteAuthVersions, versionId);
  return true;
}

/** After a successful sign-in: drafts become tested; a site without an active version gets it. */
export async function markVersionTested(
  scope: WorkspaceScope,
  siteId: string,
  versionId: string,
  runId: string,
): Promise<void> {
  const row = await requireVersion(scope, siteId, versionId);
  await scope.update(schema.siteAuthVersions, versionId, {
    testedAt: new Date(),
    testRunId: runId,
    ...(row.status === "draft" || row.status === "retired" ? { status: "tested" } : {}),
  });
  const active = await activeDefinition(scope, siteId);
  if (!active) await activateSiteVersion(scope, siteId, versionId);
}

/** The definition a run uses: the given version (a test) or the active one. */
export async function definitionForRun(
  scope: WorkspaceScope,
  siteId: string,
  versionId: string | null | undefined,
): Promise<{ id: string; version: number; definition: AuthDefinition } | null> {
  if (!versionId) return activeDefinition(scope, siteId);
  const row = await requireVersion(scope, siteId, versionId);
  const parsed = parseDefinition(row.definition);
  if (!parsed.ok) throw new ValidationError("This version's definition is invalid");
  return { id: row.id, version: row.version, definition: parsed.definition };
}

// ---------- Accounts and sessions ----------

export async function siteAccounts(
  scope: WorkspaceScope,
  box: SecretBox,
  siteId: string,
): Promise<SiteAccount[]> {
  const site = await requireSite(scope, siteId);
  const accounts = await listAccounts(scope, box, { provider: site.provider });
  const ids = accounts.map((a) => a.id);
  if (!ids.length) return [];
  const [sessions, runs, versions] = await Promise.all([
    scope.findMany(schema.siteSessions, { where: inArray(schema.siteSessions.accountId, ids) }),
    scope.findMany(schema.siteRuns, {
      where: and(
        inArray(schema.siteRuns.accountId, ids),
        inArray(schema.siteRuns.status, [...ACTIVE_RUN_STATUSES]),
      ),
    }),
    scope.findMany(schema.siteAuthVersions, {
      where: eq(schema.siteAuthVersions.connectorId, siteId),
    }),
  ]);
  const versionNumbers = new Map(versions.map((v) => [v.id, v.version]));
  return accounts.map((account) => {
    const session = sessions.find((s) => s.accountId === account.id);
    return {
      account,
      session: session ? toSession(session, box, versionNumbers) : null,
      activeRunId: runs.find((r) => r.accountId === account.id)?.id ?? null,
    };
  });
}

async function requireLoginAccount(scope: WorkspaceScope, site: ConnectorRow, accountId: string) {
  const account = await scope.findById(schema.accounts, accountId);
  if (!account || account.provider !== site.provider) throw new NotFoundError("Account not found");
  if (account.credentialType !== "login") {
    throw new ValidationError(`"${account.label}" isn't a sign-in account`);
  }
  return account;
}

/** Stores (or replaces) an account's session after a sign-in. */
export async function saveSession(
  scope: WorkspaceScope,
  box: SecretBox,
  input: {
    siteId: string;
    accountId: string;
    state: SessionState;
    status: "authenticated" | "error";
    authVersionId: string | null;
    checkError: string | null;
    expiresAt: Date | null;
  },
): Promise<void> {
  const now = new Date();
  await scope.db
    .insert(schema.siteSessions)
    .values({
      workspaceId: scope.workspaceId,
      connectorId: input.siteId,
      accountId: input.accountId,
      status: input.status,
      state: box.seal(input.state),
      authVersionId: input.authVersionId,
      authenticatedAt: now,
      checkedAt: now,
      checkError: input.checkError,
      expiresAt: input.expiresAt,
    })
    .onConflictDoUpdate({
      target: schema.siteSessions.accountId,
      set: {
        status: input.status,
        state: box.seal(input.state),
        authVersionId: input.authVersionId,
        authenticatedAt: now,
        checkedAt: now,
        checkError: input.checkError,
        expiresAt: input.expiresAt,
        updatedAt: now,
      },
      // Never cross workspaces, even on a conflicting account id.
      setWhere: eq(schema.siteSessions.workspaceId, scope.workspaceId),
    });
}

export type SessionCheckDeps = {
  box: SecretBox;
  bridges?: BridgeRegistry | null;
  fetch?: FetchFn;
};

/** Runs a definition's check in the bridge's browser, with the session restored. */
export async function browserSessionCheck(
  bridges: BridgeRegistry,
  workspaceId: string,
  input: { session: string; def: AuthDefinition; state: SessionState; domains: string[] },
): Promise<CheckOutcome & { state: SessionState }> {
  const bridge = bridges.require(workspaceId);
  const { def, domains } = input;
  await bridge.command({
    op: "open",
    session: input.session,
    domains,
    storageState: input.state.storageState,
    userAgent: input.state.userAgent,
  });
  try {
    const nav = await bridge.command({
      op: "navigate",
      session: input.session,
      url: def.check.url,
    });
    const result = await bridge.command({
      op: "check",
      session: input.session,
      check: {
        urlExcludes: def.check.urlExcludes,
        urlIncludes: def.check.urlIncludes,
        selector: def.check.selector,
        pattern: def.check.pattern,
        cookie: def.check.cookie,
      },
    });
    const captured = await bridge.command({
      op: "storageState",
      session: input.session,
      indexedDB: def.indexedDB,
    });
    const state = { storageState: captured.state, userAgent: captured.userAgent };
    const offSite = !hostInDomains(new URL(result.url).hostname, domains);
    const ok = result.ok && !offSite;
    return {
      outcome: ok ? "authenticated" : "expired",
      detail: ok
        ? "Signed in"
        : `Not signed in: ${offSite ? `ended on ${new URL(result.url).hostname}` : result.failures.join("; ")}`,
      url: result.url,
      status: nav.status,
      cookies: captured.state.cookies,
      cookiesChanged: true,
      state,
    };
  } finally {
    await bridge.command({ op: "close", session: input.session }).catch(() => {});
  }
}

/**
 * Checks an account's stored session with the active definition's check and updates its status.
 * A session that only failed inconclusively keeps its status; the error is recorded.
 */
export async function checkAccountSession(
  scope: WorkspaceScope,
  siteId: string,
  accountId: string,
  deps: SessionCheckDeps,
): Promise<SiteAccount> {
  const site = await requireSite(scope, siteId);
  await requireLoginAccount(scope, site, accountId);
  const [row] = await scope.findMany(schema.siteSessions, {
    where: eq(schema.siteSessions.accountId, accountId),
  });
  if (!row) throw new ValidationError("This account has no session yet; sign in first");
  const active = await activeDefinition(scope, siteId);
  const def = active?.definition ?? null;
  if (!def) throw new ValidationError("The site has no active sign-in definition");
  const state = deps.box.open<SessionState>(row.state);
  const { domains } = siteConfigOf(site);
  let outcome: CheckOutcome;
  let nextState = state;
  try {
    if (def.check.mode === "browser") {
      if (!deps.bridges) throw new ValidationError("Browser checks need the bridge");
      const res = await browserSessionCheck(deps.bridges, scope.workspaceId, {
        session: `check-${accountId}`,
        def,
        state,
        domains,
      });
      outcome = res;
      nextState = res.state;
    } else {
      outcome = await httpSessionCheck({
        check: def.check,
        state,
        domains,
        headers: sessionHeaders(def, state, domains),
        fetch: deps.fetch,
      });
      if (outcome.cookiesChanged) {
        nextState = { ...state, storageState: { ...state.storageState, cookies: outcome.cookies } };
      }
    }
  } catch (e) {
    // No bridge, or a broken definition: the caller should see it. Bridge hiccups are inconclusive.
    if (e instanceof ValidationError) throw e;
    outcome = {
      outcome: "inconclusive",
      detail: (e as Error).message,
      url: def.check.url,
      status: null,
      cookies: state.storageState.cookies,
      cookiesChanged: false,
    };
  }
  const status =
    outcome.outcome === "authenticated"
      ? "authenticated"
      : outcome.outcome === "expired"
        ? "expired"
        : row.status;
  await scope.update(schema.siteSessions, row.id, {
    status,
    checkedAt: new Date(),
    checkError: outcome.outcome === "authenticated" ? null : outcome.detail,
    ...(nextState !== state ? { state: deps.box.seal(nextState) } : {}),
    ...(outcome.outcome === "authenticated"
      ? { authVersionId: active!.id, expiresAt: expiryHint(def, nextState.storageState.cookies) }
      : {}),
  });
  const accounts = await siteAccounts(scope, deps.box, siteId);
  return accounts.find((a) => a.account.id === accountId)!;
}

export async function forgetSession(
  scope: WorkspaceScope,
  siteId: string,
  accountId: string,
): Promise<boolean> {
  const site = await requireSite(scope, siteId);
  await requireLoginAccount(scope, site, accountId);
  const [row] = await scope.findMany(schema.siteSessions, {
    where: eq(schema.siteSessions.accountId, accountId),
  });
  if (row) await scope.delete(schema.siteSessions, row.id);
  return true;
}

/**
 * Cron: re-checks authenticated sessions whose active definition checks over HTTP and that
 * weren't checked in the last `olderThanMs`. Browser checks run when asked (they need the bridge).
 */
export async function checkDueSessions(
  db: Database,
  deps: SessionCheckDeps & { olderThanMs?: number },
): Promise<{ checked: number; expired: number }> {
  const cutoff = new Date(Date.now() - (deps.olderThanMs ?? 5.5 * 3600 * 1000));
  const due = await db
    .select()
    .from(schema.siteSessions)
    .where(
      and(
        eq(schema.siteSessions.status, "authenticated"),
        or(
          sql`${schema.siteSessions.checkedAt} is null`,
          lt(schema.siteSessions.checkedAt, cutoff),
        ),
      ),
    );
  let checked = 0;
  let expired = 0;
  for (const row of due) {
    const scope = new WorkspaceScope(db, row.workspaceId);
    const active = await activeDefinition(scope, row.connectorId);
    if (!active || active.definition.check.mode !== "http") continue;
    try {
      const res = await checkAccountSession(scope, row.connectorId, row.accountId, {
        box: deps.box,
        fetch: deps.fetch,
      });
      checked++;
      if (res.session?.status === "expired") expired++;
    } catch (e) {
      console.error("[sites] session check failed", (e as Error).message);
    }
  }
  return { checked, expired };
}

// ---------- Runs ----------

export async function listSiteRuns(
  scope: WorkspaceScope,
  siteId: string,
  limit = 30,
): Promise<SiteRunSummary[]> {
  await requireSite(scope, siteId);
  const rows = await scope.findMany(schema.siteRuns, {
    where: eq(schema.siteRuns.connectorId, siteId),
    orderBy: desc(schema.siteRuns.createdAt),
    limit,
  });
  const { labels, versions } = await runLookups(scope, rows);
  return rows.map((r) => toSummary(r, labels, versions));
}

export async function getSiteRun(scope: WorkspaceScope, runId: string): Promise<SiteRun> {
  const row = await scope.findById(schema.siteRuns, runId);
  if (!row) throw new NotFoundError("Run not found");
  return toRun(scope, row);
}

/** The UI's signals to a running sign-in: the person finished, or wants to stop. */
export async function controlSiteRun(
  scope: WorkspaceScope,
  runId: string,
  action: "confirm" | "cancel",
): Promise<SiteRun> {
  const row = await scope.findById(schema.siteRuns, runId);
  if (!row) throw new NotFoundError("Run not found");
  if (!(ACTIVE_RUN_STATUSES as readonly string[]).includes(row.status)) {
    throw new ConflictError("The run has finished");
  }
  if (action === "cancel" && row.status === "queued") {
    await scope.update(schema.siteRuns, runId, {
      status: "cancelled",
      error: "Cancelled",
      finishedAt: new Date(),
    });
  } else {
    await scope.update(schema.siteRuns, runId, { control: action });
  }
  return getSiteRun(scope, runId);
}

/** Queues an inspection or a sign-in as a `sites.run` job. */
export async function startSiteRun(
  scope: WorkspaceScope,
  input: {
    siteId: string;
    kind: "inspect" | "login" | "record";
    accountId?: string | null;
    versionId?: string | null;
    mode?: "auto" | "manual";
    useAi?: boolean;
    /** Recordings: the page to start on (default: the start page). */
    url?: string | null;
  },
  deps: { jobs: JobRuntime; bridges: BridgeRegistry },
): Promise<SiteRun> {
  const site = await requireSite(scope, input.siteId);
  // Fail now rather than in the job when there's no browser to drive.
  deps.bridges.require(scope.workspaceId);
  let authVersionId: string | null = null;
  if (input.kind === "login") {
    if (!input.accountId) throw new ValidationError("Pick the account to sign in");
    await requireLoginAccount(scope, site, input.accountId);
    const busy = await scope.findMany(schema.siteRuns, {
      where: and(
        eq(schema.siteRuns.accountId, input.accountId),
        inArray(schema.siteRuns.status, [...ACTIVE_RUN_STATUSES]),
      ),
    });
    if (busy.length) throw new ConflictError("This account is already signing in");
    const def = await definitionForRun(scope, site.id, input.versionId);
    if (!def) {
      throw new ValidationError(
        "The site has no sign-in definition yet: inspect it, or save one, then test it",
      );
    }
    const issues = checkDefinitionDomains(def.definition, siteConfigOf(site).domains);
    if (issues.length) throw new ValidationError(`Fix the definition first: ${issues[0]!.message}`);
    authVersionId = def.id;
  }
  if (input.kind === "record") {
    if (input.url && !urlInDomains(input.url, siteConfigOf(site).domains)) {
      throw new ValidationError("Start the recording on a page of the site");
    }
    if (input.accountId) {
      await requireLoginAccount(scope, site, input.accountId);
      const [session] = await scope.findMany(schema.siteSessions, {
        where: eq(schema.siteSessions.accountId, input.accountId),
      });
      if (!session || session.status !== "authenticated") {
        throw new ValidationError("Sign this account in first: the recording starts signed in");
      }
    }
  }
  const row = await scope.insert(schema.siteRuns, {
    connectorId: site.id,
    kind: input.kind,
    accountId: input.accountId ?? null,
    authVersionId,
    mode: input.kind === "login" ? (input.mode ?? "auto") : null,
    observations:
      input.kind === "inspect"
        ? { useAi: input.useAi !== false }
        : input.kind === "record"
          ? { useAi: input.useAi !== false, url: input.url ?? null }
          : {},
  });
  const jobId = await deps.jobs.send(SITE_RUN_JOB, {
    workspaceId: scope.workspaceId,
    runId: row.id,
  });
  await scope.update(schema.siteRuns, row.id, { jobId });
  return getSiteRun(scope, row.id);
}

/** At boot: runs a restart interrupted can't continue (their browser session is gone). */
export async function failInterruptedSiteRuns(db: Database): Promise<number> {
  const rows = await db
    .update(schema.siteRuns)
    .set({ status: "failed", error: "The server restarted during the run", finishedAt: new Date() })
    .where(inArray(schema.siteRuns.status, ["running", "waiting"]))
    .returning({ id: schema.siteRuns.id });
  return rows.length;
}
