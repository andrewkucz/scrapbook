/**
 * Site runs (ADR 0033): inspecting a site's way in and signing accounts in, driven through the
 * bridge from a `sites.run` job, plus the AI proposer.
 *
 * - **Inspect** opens the start page, follows the sign-in link, detects the form and saves draft
 *   definitions: one from the heuristics, one from the AI proposer when it's configured.
 * - **Sign in** opens the sign-in page (with the account's previous browser state, so a
 *   remembered device needs fewer second factors), runs the steps, and hands over to the person
 *   whenever automation is stuck: a CAPTCHA, a code, a step that didn't work. Credentials are
 *   typed at most once per run, only on the definition's credential domains. Then the session
 *   is captured, checked, and sealed.
 * - **Propose** asks the model for a draft from value-free page outlines and what went wrong.
 *   Drafts never become active without a successful sign-in; nothing here rewrites an active
 *   definition by itself.
 */
import { schema } from "@scrapbook/db";
import {
  type AuthDefinition,
  type AuthStep,
  type CredentialField,
  type Target,
  credentialDomainsOf,
  describeStep,
  parseDefinition,
  unobservedCredentialDomains,
} from "@scrapbook/sites/definition";
import {
  detectChallenge,
  detectLoginForm,
  draftDefinition,
  findLoginEntry,
  manualDefinition,
} from "@scrapbook/sites/detect";
import { hostInDomains } from "@scrapbook/sites/domains";
import { outlineSnapshot, stripUrl } from "@scrapbook/sites/outline";
import { BridgeError, type CommandOf, type CommandOp } from "@scrapbook/sites/protocol";
import { type Capture, detectCandidates, redactCapture } from "@scrapbook/sites/capture";
import { type PageSnapshot, storageStateSchema } from "@scrapbook/sites/snapshot";
import { totp } from "@scrapbook/sites/totp";
import type { BridgeTry, SiteAuthVersion } from "@scrapbook/contract";
import type { FetchFn } from "@scrapbook/signals";
import { and, desc, eq } from "drizzle-orm";

import { type LoginCredential, openLoginCredential } from "./accounts";
import type { BridgeConnection, BridgeRegistry } from "./bridges";
import { capabilityAiUnavailable, proposeFromRecording } from "./capability-proposer";
import type { LlmConfig } from "./classifier";
import { NotFoundError, ValidationError } from "./errors";
import { defineJob } from "./jobs";
import type { WorkspaceScope } from "./scope";
import type { SecretBox } from "./secrets";
import { saveCapabilityVersion } from "./site-capabilities";
import {
  type CheckOutcome,
  type SessionState,
  expiryHint,
  httpSessionCheck,
  requireSite,
  sessionHeaders,
  sessionRowFor,
  siteConfigOf,
} from "./site-sessions";
import {
  SITE_RUN_JOB,
  browserSessionCheck,
  checkDueSessions,
  definitionForRun,
  markVersionTested,
  saveSession,
  saveSiteVersion,
} from "./sites";

export type SiteRunDeps = {
  box: SecretBox;
  bridges: BridgeRegistry;
  llm?: LlmConfig | null;
  /** The hub's HTTP checks (tests pass a fake). */
  fetch?: FetchFn;
  /** How often a waiting sign-in looks for success and the UI's signals. */
  pollMs?: number;
  /** How long a sign-in waits for the person. */
  waitMs?: number;
  /** After the steps, how long to wait for success before asking the person. */
  settleMs?: number;
};

type RunRow = typeof schema.siteRuns.$inferSelect;
type LogEntry = { at: string; level: "info" | "warn" | "error"; message: string };

class Cancelled extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Writes a run's progress as it happens, so the UI can follow along. */
class RunRecorder {
  readonly log: LogEntry[];
  readonly observations: Record<string, unknown>;

  constructor(
    private readonly scope: WorkspaceScope,
    readonly row: RunRow,
  ) {
    this.log = [...(row.log as LogEntry[])];
    this.observations = { ...row.observations };
  }

  async patch(fields: Partial<typeof schema.siteRuns.$inferInsert>) {
    await this.scope.update(schema.siteRuns, this.row.id, fields);
  }

  async note(message: string, level: LogEntry["level"] = "info") {
    this.log.push({ at: new Date().toISOString(), level, message: message.slice(0, 1000) });
    await this.patch({ log: this.log });
  }

  async observe(key: string, value: unknown) {
    this.observations[key] = value;
    await this.patch({ observations: this.observations });
  }

  async screenshot(bridge: BridgeConnection, session: string) {
    try {
      const shot = await bridge.command({ op: "screenshot", session });
      await this.patch({ screenshot: shot.image, url: shot.url });
    } catch {
      // A screenshot is a nicety; the run goes on without it.
    }
  }

  /** The UI's latest signal (`confirm` / `cancel`), if any. */
  async control(): Promise<string | null> {
    const row = await this.scope.findById(schema.siteRuns, this.row.id);
    return row?.control ?? null;
  }

  async finish(status: "succeeded" | "failed" | "cancelled", error: string | null = null) {
    if (error) await this.note(error, status === "failed" ? "error" : "warn");
    await this.patch({
      status,
      error,
      waitingFor: null,
      control: null,
      finishedAt: new Date(),
    });
  }
}

/** Runs a queued inspection or sign-in. Safe to call twice: only queued runs start. */
export async function runSiteRun(
  scope: WorkspaceScope,
  runId: string,
  deps: SiteRunDeps,
): Promise<void> {
  const row = await scope.findById(schema.siteRuns, runId);
  if (!row || row.status !== "queued") return;
  const rec = new RunRecorder(scope, row);
  await rec.patch({ status: "running", startedAt: new Date() });
  const session = `run-${runId}`;
  let bridge: BridgeConnection | null = null;
  try {
    const site = await requireSite(scope, row.connectorId);
    bridge = deps.bridges.require(scope.workspaceId);
    if (row.kind === "inspect") await inspect(scope, rec, bridge, session, site, deps);
    else if (row.kind === "record") await recordTask(scope, rec, bridge, session, site, deps);
    else await signIn(scope, rec, bridge, session, site, deps);
  } catch (e) {
    if (e instanceof Cancelled) await rec.finish("cancelled", "Cancelled");
    else if (e instanceof BridgeError && (e.code === "closed" || e.code === "no_session")) {
      await rec.finish("failed", `The browser went away: ${e.message}`);
    } else await rec.finish("failed", errorText(e));
  } finally {
    if (bridge?.isOpen) await bridge.command({ op: "close", session }).catch(() => {});
  }
}

const AUTH_PATH = /log-?in|sign-?in|sign_in|session|auth|token|oauth|account|password|2fa|mfa/i;

async function authRequests(bridge: BridgeConnection, session: string) {
  try {
    const { entries } = await bridge.command({ op: "network", session });
    return entries
      .filter(
        (e) =>
          e.resourceType === "document" || e.resourceType === "fetch" || e.resourceType === "xhr",
      )
      .filter((e) => AUTH_PATH.test(new URL(e.url).pathname) || e.method !== "GET")
      .slice(-30)
      .map((e) => ({
        method: e.method,
        url: stripUrl(e.url),
        status: e.status,
        type: e.resourceType,
      }));
  } catch {
    return [];
  }
}

const pageObservation = (role: string, s: PageSnapshot) => ({
  role,
  url: stripUrl(s.url),
  title: s.title,
  outline: outlineSnapshot(s),
  challenge: detectChallenge(s)?.detail ?? null,
});

async function settle(bridge: BridgeConnection, session: string, ms = 1500) {
  await sleep(ms);
  return bridge.command({ op: "snapshot", session });
}

// ---------- Inspect ----------

async function inspect(
  scope: WorkspaceScope,
  rec: RunRecorder,
  bridge: BridgeConnection,
  session: string,
  site: typeof schema.connectors.$inferSelect,
  deps: SiteRunDeps,
) {
  const { startUrl, domains } = siteConfigOf(site);
  await bridge.command({ op: "open", session, domains });
  await rec.note(`Opening ${startUrl}`);
  await bridge.command({ op: "navigate", session, url: startUrl });
  const start = await settle(bridge, session, 800);
  await rec.screenshot(bridge, session);
  const pages = [pageObservation("start", start)];

  let formPage = start;
  let form = detectLoginForm(start);
  let entry: { page: PageSnapshot; selector: string } | null = null;
  if (form) {
    await rec.note("The start page has a sign-in form");
  } else {
    const found = findLoginEntry(start);
    if (found) {
      await rec.note(`Found "${found.text}"; following it`);
      try {
        await bridge.command({ op: "click", session, target: { css: found.selector } });
        formPage = await settle(bridge, session);
        form = detectLoginForm(formPage);
        if (!form) {
          formPage = await settle(bridge, session, 3000);
          form = detectLoginForm(formPage);
        }
        entry = { page: start, selector: found.selector };
        pages.push(pageObservation("login", formPage));
        await rec.screenshot(bridge, session);
      } catch (e) {
        await rec.note(`Couldn't follow it: ${errorText(e)}`, "warn");
      }
    } else {
      await rec.note("No sign-in link or form on the start page", "warn");
    }
  }
  const challenge = detectChallenge(formPage);
  if (challenge) await rec.note(`${challenge.detail}: sign-ins will need you`, "warn");
  await rec.observe("pages", pages);
  await rec.observe("detection", {
    form: form?.kind ?? null,
    entry: entry ? entry.selector : null,
    challenge: challenge?.detail ?? null,
  });
  await rec.observe("authRequests", await authRequests(bridge, session));

  const created: { version: number; source: string }[] = [];
  const save = async (
    definition: AuthDefinition,
    source: "detected" | "ai",
    note: string,
    aiCallId?: string,
  ) => {
    try {
      const v = await saveSiteVersion(scope, site.id, { definition, source, note, aiCallId });
      created.push({ version: v.version, source });
      await rec.note(`Saved draft v${v.version} (${source}): ${note}`);
    } catch (e) {
      await rec.note(`The ${source} draft was refused: ${errorText(e)}`, "warn");
    }
  };
  if (form) {
    await save(
      draftDefinition({ startUrl, siteDomains: domains, formPage, form, entry }),
      "detected",
      form.kind === "password" ? "Username and password form" : "Username first, then password",
    );
  } else {
    const url = new URL(formPage.url);
    await save(
      manualDefinition({
        startUrl,
        loginUrl: formPage !== start && !url.search ? `${url.origin}${url.pathname}` : null,
      }),
      "detected",
      "No form found: sign in by hand",
    );
  }

  if (rec.observations.useAi !== false) {
    const why = await aiUnavailable(scope, deps.llm);
    if (why) {
      await rec.note(why, "warn");
    } else {
      await rec.note("Asking the AI proposer for a draft");
      try {
        const proposal = await callProposer(scope, deps.llm!, {
          site: { name: site.name, startUrl, domains },
          pages,
          authRequests: rec.observations.authRequests as unknown[],
        });
        if (proposal.definition) {
          refuseUnseenCredentialDomains(proposal.definition, domains, observedHosts(pages));
          await save(
            proposal.definition,
            "ai",
            proposal.reason || "AI proposal",
            proposal.aiCallId,
          );
        } else {
          await rec.note(`The AI proposal was unusable: ${proposal.error}`, "warn");
        }
      } catch (e) {
        await rec.note(`The AI proposer failed: ${errorText(e)}`, "warn");
      }
    }
  }
  await rec.observe("versions", created);
  await rec.finish("succeeded");
}

// ---------- Record a task (capabilities, ADR 0035) ----------

const MAX_STORED_BODY = 20_000;

/** What a recording keeps: bodies cut short, at most the last 150 exchanges. */
function storedCapture(capture: Capture): Capture {
  const cut = (b: string | null) =>
    b && b.length > MAX_STORED_BODY ? b.slice(0, MAX_STORED_BODY) : b;
  return {
    actions: capture.actions.slice(-200),
    exchanges: capture.exchanges.slice(-150).map((e) => ({
      ...e,
      requestBody: cut(e.requestBody),
      responseBody: cut(e.responseBody),
      truncated: e.truncated || (e.responseBody?.length ?? 0) > MAX_STORED_BODY,
    })),
  };
}

/**
 * Opens the site signed in (when an account is given), records while the person does a task
 * once, then detects candidates in the capture and saves drafts: one per candidate from
 * detection, and the AI proposer's. Nothing becomes active until a test passes.
 */
async function recordTask(
  scope: WorkspaceScope,
  rec: RunRecorder,
  bridge: BridgeConnection,
  session: string,
  site: typeof schema.connectors.$inferSelect,
  deps: SiteRunDeps,
) {
  const row = rec.row;
  const { startUrl, domains } = siteConfigOf(site);
  const url = (typeof row.observations.url === "string" && row.observations.url) || startUrl;
  let state: SessionState | null = null;
  let sessionId: string | null = null;
  if (row.accountId) {
    const existing = await sessionRowFor(scope, row.accountId);
    if (!existing) throw new ValidationError("The account has no session; sign it in first");
    state = deps.box.open<SessionState>(existing.state);
    sessionId = existing.id;
  }
  await bridge.command({
    op: "open",
    session,
    domains,
    storageState: state?.storageState ?? null,
    userAgent: state?.userAgent ?? null,
  });
  await bridge.command({ op: "record", session, on: true });
  await rec.note(`Recording on ${stripUrl(url)}${row.accountId ? " (signed in)" : ""}`);
  await bridge.command({ op: "navigate", session, url });
  await rec.screenshot(bridge, session);

  const waitingFor = "Do the task once in the browser window, then press Done";
  await rec.patch({ status: "waiting", waitingFor, control: null });
  await rec.note(`Waiting for you: ${waitingFor}`);
  await bridge.command({ op: "focus", session }).catch(() => {});
  const pollMs = deps.pollMs ?? 2000;
  const deadline = Date.now() + (deps.waitMs ?? 20 * 60_000);
  let polls = 0;
  for (;;) {
    const control = await rec.control();
    if (control === "cancel") throw new Cancelled();
    if (control === "confirm") break;
    if (Date.now() > deadline) throw new Error("Timed out waiting for the task");
    if (++polls % 3 === 0) await rec.screenshot(bridge, session);
    await sleep(pollMs);
  }
  await rec.patch({ status: "running", waitingFor: null, control: null });
  await rec.screenshot(bridge, session);

  const { capture: raw } = await bridge.command({ op: "capture", session });
  const captured = await bridge.command({ op: "storageState", session }).catch(() => null);
  // Redacted on the bridge already; again here with every cookie value the session has.
  const secrets = [
    ...(state?.storageState.cookies ?? []).map((c) => c.value),
    ...(captured?.state.cookies ?? []).map((c) => c.value),
  ];
  const capture = storedCapture(redactCapture(raw, secrets));
  if (sessionId && state && captured) {
    // The recording kept the session alive: store what the site rotated.
    await scope.update(schema.siteSessions, sessionId, {
      state: deps.box.seal({ ...state, storageState: captured.state }),
    });
  }
  await rec.observe("capture", capture);
  await rec.note(
    `Captured ${capture.actions.length} actions and ${capture.exchanges.length} requests`,
  );

  const candidates = detectCandidates(capture, domains);
  const found: {
    label: string;
    kind: string;
    key: string;
    version: number | null;
    effect: string;
    error: string | null;
  }[] = [];
  for (const c of candidates) {
    try {
      const v = await saveCapabilityVersion(scope, site.id, {
        definition: c.draft,
        source: "detected",
        note: `Detected: ${c.label}`,
      });
      found.push({
        label: c.label,
        kind: c.kind,
        key: v.key,
        version: v.version,
        effect: c.effect,
        error: null,
      });
      await rec.note(`Drafted ${v.key} v${v.version} from ${c.label}`);
    } catch (e) {
      found.push({
        label: c.label,
        kind: c.kind,
        key: c.draft.key,
        version: null,
        effect: c.effect,
        error: errorText(e),
      });
      await rec.note(`${c.label} couldn't be drafted: ${errorText(e)}`, "warn");
    }
  }
  if (!candidates.length) {
    await rec.note(
      "Detection found no same-site JSON, GraphQL or form request; a browser workflow may fit (Ask AI, or write one)",
      "warn",
    );
  }
  await rec.observe("candidates", found);

  if (row.observations.useAi !== false) {
    const why = await capabilityAiUnavailable(scope, deps.llm);
    if (why) {
      await rec.note(why, "warn");
    } else {
      await rec.note("Asking the AI proposer for drafts");
      try {
        const out = await proposeFromRecording(scope, site, { capture, candidates }, deps.llm!);
        if (out.error) await rec.note(`The AI proposer failed: ${out.error}`, "warn");
        for (const v of out.saved)
          await rec.note(`Saved AI draft ${v.key} v${v.version}: ${v.note ?? ""}`);
        for (const r of out.refused) await rec.note(`An AI draft was refused: ${r}`, "warn");
        await rec.observe(
          "aiDrafts",
          out.saved.map((v) => ({ key: v.key, version: v.version, note: v.note })),
        );
      } catch (e) {
        await rec.note(`The AI proposer failed: ${errorText(e)}`, "warn");
      }
    }
  }
  await rec.finish("succeeded");
}

// ---------- Sign in ----------

function credentialValue(credential: LoginCredential, field: CredentialField): string | null {
  if (field === "username") return credential.username || null;
  if (field === "password") return credential.password || null;
  return credential.totpSecret ? totp(credential.totpSecret) : null;
}

async function signIn(
  scope: WorkspaceScope,
  rec: RunRecorder,
  bridge: BridgeConnection,
  session: string,
  site: typeof schema.connectors.$inferSelect,
  deps: SiteRunDeps,
) {
  const row = rec.row;
  if (!row.accountId) throw new ValidationError("The account was deleted");
  const found = await definitionForRun(scope, site.id, row.authVersionId);
  if (!found) throw new ValidationError("The site has no sign-in definition");
  const def = found.definition;
  const { domains } = siteConfigOf(site);
  const credentialDomains = credentialDomainsOf(def, domains);
  const { row: account, credential } = await openLoginCredential(scope, deps.box, row.accountId);
  const pollMs = deps.pollMs ?? 2000;

  let previous: SessionState | null = null;
  const existing = await sessionRowFor(scope, account.id);
  if (existing) {
    try {
      previous = deps.box.open<SessionState>(existing.state);
    } catch {
      previous = null;
    }
  }

  await bridge.command({
    op: "open",
    session,
    domains: [...new Set([...domains, ...credentialDomains])],
    storageState: previous?.storageState ?? null,
    userAgent: previous?.userAgent ?? null,
  });
  await rec.note(
    `Signing in "${account.label}" with v${found.version}${previous ? " (from the last session)" : ""}`,
  );
  await bridge.command({ op: "navigate", session, url: def.loginUrl });
  await rec.screenshot(bridge, session);

  /**
   * Signed in: the success check holds on a page of the site itself, and the page asks for
   * nothing more (no password field, no code or CAPTCHA). A loose success check, like "not on
   * the sign-in path", would otherwise pass on a verification page.
   */
  const signedIn = async (): Promise<boolean> => {
    try {
      const res = await bridge.command({ op: "check", session, check: def.success });
      if (!res.ok || !hostInDomains(new URL(res.url).hostname, domains)) return false;
      const snap = await bridge.command({ op: "snapshot", session });
      return detectLoginForm(snap)?.kind !== "password" && !detectChallenge(snap);
    } catch (e) {
      if (e instanceof BridgeError && (e.code === "closed" || e.code === "no_session")) throw e;
      return false;
    }
  };
  const checkControl = async () => {
    const control = await rec.control();
    if (control === "cancel") throw new Cancelled();
    return control;
  };

  let handOver: string | null = null;
  const alreadyIn = def.strategy === "manual" || row.mode === "manual" ? false : await signedIn();
  if (alreadyIn) {
    await rec.note("Already signed in from the last session");
  } else if (row.mode === "manual") {
    handOver = "Sign in in the browser window";
  } else {
    handOver = await runSteps(
      rec,
      bridge,
      session,
      def,
      credential,
      credentialDomains,
      checkControl,
    );
    if (!handOver && def.strategy === "manual") handOver = "Sign in in the browser window";
    if (!handOver) {
      // Give the site a moment to finish; then look for a challenge before asking for help.
      const until = Date.now() + (deps.settleMs ?? 15_000);
      let done = await signedIn();
      while (!done && Date.now() < until) {
        await checkControl();
        await sleep(Math.min(pollMs, 1000));
        done = await signedIn();
      }
      if (!done) {
        const snap = await bridge.command({ op: "snapshot", session }).catch(() => null);
        const challenge = snap ? detectChallenge(snap) : null;
        if (snap) await rec.observe("pages", [pageObservation("after steps", snap)]);
        handOver = challenge
          ? `${challenge.detail}: finish signing in in the browser window`
          : "The steps ran but the sign-in didn't finish: check the browser window";
        if (snap?.alerts.length)
          await rec.note(`The page says: ${snap.alerts.slice(0, 3).join(" | ")}`, "warn");
      }
    }
  }

  if (handOver) {
    await rec.patch({ status: "waiting", waitingFor: handOver, control: null });
    await rec.note(`Waiting for you: ${handOver}`);
    await bridge.command({ op: "focus", session }).catch(() => {});
    await rec.screenshot(bridge, session);
    const deadline = Date.now() + (deps.waitMs ?? 10 * 60_000);
    let polls = 0;
    for (;;) {
      if ((await checkControl()) === "confirm") {
        await rec.note("You confirmed the sign-in");
        break;
      }
      if (await signedIn()) {
        await rec.note("Signed in");
        break;
      }
      if (Date.now() > deadline) throw new Error("Timed out waiting for the sign-in");
      if (++polls % 3 === 0) await rec.screenshot(bridge, session);
      await sleep(pollMs);
    }
    await rec.patch({ status: "running", waitingFor: null, control: null });
  }

  // Capture the session and prove it works with the definition's check.
  const captured = await bridge.command({ op: "storageState", session, indexedDB: def.indexedDB });
  const parsed = storageStateSchema.safeParse(captured.state);
  if (!parsed.success) throw new Error("The bridge sent an unreadable browser state");
  let state: SessionState = { storageState: parsed.data, userAgent: captured.userAgent || null };
  await rec.note(
    `Captured ${state.storageState.cookies.length} cookies; checking ${def.check.url} (${def.check.mode})`,
  );
  let outcome: CheckOutcome;
  if (def.check.mode === "http") {
    outcome = await httpSessionCheck({
      check: def.check,
      state,
      domains,
      headers: sessionHeaders(def, state, domains),
      fetch: deps.fetch,
    });
    if (outcome.cookiesChanged) {
      state = { ...state, storageState: { ...state.storageState, cookies: outcome.cookies } };
    }
  } else {
    // Same window, already signed in: open the check page there.
    await bridge.command({ op: "close", session }).catch(() => {});
    const res = await browserSessionCheck(deps.bridges, scope.workspaceId, {
      session,
      def,
      state,
      domains,
    });
    outcome = res;
    state = res.state;
  }
  await rec.observe("check", {
    outcome: outcome.outcome,
    detail: outcome.detail,
    url: stripUrl(outcome.url),
    status: outcome.status,
  });
  const ok = outcome.outcome === "authenticated";
  await saveSession(scope, deps.box, {
    siteId: site.id,
    accountId: account.id,
    state,
    status: ok ? "authenticated" : "error",
    authVersionId: found.id,
    checkError: ok ? null : outcome.detail,
    expiresAt: expiryHint(def, state.storageState.cookies),
  });
  if (!ok) {
    await rec.observe("authRequests", await authRequests(bridge, session));
    const hint =
      outcome.outcome === "inconclusive" && def.check.mode === "http"
        ? " The site may block requests from the server: try the browser check mode."
        : " The session is kept: fix the check, then check the session again.";
    throw new Error(`Signed in, but the check failed: ${outcome.detail}.${hint}`);
  }
  await markVersionTested(scope, site.id, found.id, row.id);
  await rec.note("Signed in and checked; the session is saved");
  await rec.finish("succeeded");
}

/**
 * Runs the definition's steps. Returns why the person should take over, or null when the steps
 * all ran. Credentials go only through `fillSecret`, which the bridge refuses off the credential
 * domains.
 */
async function runSteps(
  rec: RunRecorder,
  bridge: BridgeConnection,
  session: string,
  def: AuthDefinition,
  credential: LoginCredential,
  credentialDomains: string[],
  checkControl: () => Promise<string | null>,
): Promise<string | null> {
  for (const [i, step] of def.steps.entries()) {
    if ((await checkControl()) === "confirm") return null;
    const label = `Step ${i + 1}: ${describeStep(step)}`;
    try {
      const handed = await runStep(bridge, session, def, step, credential, credentialDomains);
      if (handed) return handed;
      await rec.note(label);
    } catch (e) {
      if (e instanceof BridgeError && e.code === "domain") {
        throw new Error(
          `${label} refused: the page isn't on the credential domains (${credentialDomains.join(", ")}). ${e.message}`,
        );
      }
      if (e instanceof BridgeError && (e.code === "closed" || e.code === "no_session")) throw e;
      if (step.op === "click" && step.optional) {
        await rec.note(`${label}: not there, skipped`);
        continue;
      }
      await rec.note(`${label} didn't work: ${errorText(e)}`, "warn");
      const snap = await bridge.command({ op: "snapshot", session }).catch(() => null);
      if (snap) await rec.observe("pages", [pageObservation(`stuck at step ${i + 1}`, snap)]);
      const challenge = snap ? detectChallenge(snap) : null;
      return challenge
        ? `${challenge.detail}: finish signing in in the browser window`
        : `Step ${i + 1} (${describeStep(step)}) didn't work: finish signing in in the browser window`;
    } finally {
      await rec.screenshot(bridge, session);
    }
  }
  return null;
}

async function runStep(
  bridge: BridgeConnection,
  session: string,
  def: AuthDefinition,
  step: AuthStep,
  credential: LoginCredential,
  credentialDomains: string[],
): Promise<string | null> {
  switch (step.op) {
    case "goto":
      await bridge.command({ op: "navigate", session, url: step.url });
      return null;
    case "click":
      await bridge.command({ op: "click", session, target: step.target });
      return null;
    case "fill": {
      if (step.value !== undefined) {
        await bridge.command({ op: "fill", session, target: step.target, value: step.value });
        return null;
      }
      const field = step.credential!;
      const value = credentialValue(credential, field);
      if (!value) {
        return `The account has no ${field === "totp" ? "TOTP secret" : field}: type it in the browser window`;
      }
      await bridge.command({
        op: "fillSecret",
        session,
        target: step.target,
        value,
        domains: credentialDomains,
      });
      return null;
    }
    case "press":
      await bridge.command({ op: "press", session, key: step.key, target: step.target });
      return null;
    case "waitFor":
      await bridge.command({
        op: "waitFor",
        session,
        target: step.target,
        urlIncludes: step.urlIncludes,
        timeoutMs: step.timeoutMs ?? 15_000,
      });
      return null;
    case "handOver":
      return step.reason || `Over to you (${def.strategy})`;
  }
}

// ---------- Jobs ----------

export function siteRunJob(scopeFor: (workspaceId: string) => WorkspaceScope, deps: SiteRunDeps) {
  return defineJob<{ workspaceId: string; runId: string }, { ok: boolean }>({
    name: SITE_RUN_JOB,
    // A sign-in is never retried by itself: a second automatic attempt could lock the account.
    retryLimit: 0,
    expireInSeconds: 30 * 60,
    handler: async (job) => {
      await runSiteRun(scopeFor(job.data.workspaceId), job.data.runId, deps);
      return { ok: true };
    },
  });
}

export const SITE_SESSIONS_CHECK_JOB = "sites.checkSessions";

/** Every 6 hours: HTTP checks of authenticated sessions, so expiry shows up before a run fails. */
export function siteSessionsCheckJob(
  db: Parameters<typeof checkDueSessions>[0],
  deps: { box: SecretBox; fetch?: FetchFn },
) {
  return defineJob<{ workspaceId?: string }, { checked: number; expired: number }>({
    name: SITE_SESSIONS_CHECK_JOB,
    cron: "23 */6 * * *",
    retryLimit: 0,
    handler: () => checkDueSessions(db, deps),
  });
}

// ---------- Trying the bridge ----------

/** Opens a page in the bridge's browser, inspects it, and closes it. */
export async function tryBridge(
  bridges: BridgeRegistry,
  workspaceId: string,
  url: string,
): Promise<BridgeTry> {
  const bridge = bridges.require(workspaceId);
  const session = `try-${Date.now().toString(36)}`;
  const host = new URL(url).hostname;
  const run = <O extends CommandOp>(cmd: CommandOf<O>) =>
    bridge.command(cmd).catch((e: unknown) => {
      throw new ValidationError(`The bridge couldn't ${cmd.op}: ${errorText(e)}`);
    });
  await run({ op: "open", session, domains: [host] });
  try {
    const nav = await run({ op: "navigate", session, url });
    await sleep(800);
    const snap = await run({ op: "snapshot", session });
    const shot = await run({ op: "screenshot", session });
    const net = await run({ op: "network", session });
    return {
      url: nav.url,
      title: nav.title,
      status: nav.status,
      screenshot: shot.image,
      outline: outlineSnapshot(snap),
      loginEntry: findLoginEntry(snap)?.text ?? null,
      loginForm: detectLoginForm(snap)?.kind ?? null,
      challenge: detectChallenge(snap)?.detail ?? null,
      requests: net.entries.length,
    };
  } finally {
    await bridge.command({ op: "close", session }).catch(() => {});
  }
}

// ---------- AI proposer ----------

/** Why the proposer can't run here, or null when it can. */
/**
 * The model for site drafts (`SITES_MODEL`). Separate from the classifier's: drafts are rare and
 * need careful reasoning, and a bad draft costs a sign-in attempt, so they get the stronger model.
 */
export const DEFAULT_SITES_MODEL = "anthropic/claude-opus-5.5";

async function aiUnavailable(scope: WorkspaceScope, llm: LlmConfig | null | undefined) {
  if (!llm) return "AI isn't configured on the server (OPENROUTER_API_KEY), so there's no AI draft";
  const [ws] = await scope.db
    .select({ settings: schema.workspaces.settings })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, scope.workspaceId));
  if (ws?.settings.aiEnabled === false)
    return "AI is off for this workspace, so there's no AI draft";
  return null;
}

const PROPOSER_SYSTEM = `You write sign-in definitions for a browser automation runner. A definition is data, not code: the runner opens loginUrl, runs the steps, then checks the sign-in worked.

Rules:
- Use only elements from the page outlines. Prefer the css selectors they give; otherwise target by role and accessible name, label, placeholder or text.
- Never invent credential values. A fill step either types a credential field ("username", "password", "totp") or a literal, non-secret value.
- Steps: goto (url on the site), click (optional: true for things that may not appear, like cookie banners), fill, press (Enter, Tab, Escape, Space), waitFor (an element and/or urlIncludes), handOver (a person must do something: a CAPTCHA, an emailed code, a passkey).
- If signing in needs a third-party account ("Sign in with Google/Apple"), a CAPTCHA every time, or a passkey, use strategy "manual" and no credential fills.
- When the sign-in form lives on another domain (an identity provider), list that domain in credentialDomains; otherwise leave it empty.
- success is checked repeatedly on the current page while signing in: something true only once signed in, e.g. urlExcludes with the sign-in path.
- check proves a stored session still works later: a page on the site (url), mode "http" (fetched without a browser; use a pattern that matches text only signed-in pages contain, like a sign-out link) or "browser" (for apps that render client-side; may use a selector).
- When a previous attempt failed, fix what the evidence points to and keep what worked.
- reason: one or two sentences on what you changed or assumed.`;

const nullable = (type: string) => ({ type: [type, "null"] });

const PAGE_CHECK_PROPS = {
  urlExcludes: { type: "array", items: { type: "string" } },
  urlIncludes: nullable("string"),
  selector: nullable("string"),
  pattern: nullable("string"),
  cookie: nullable("string"),
};

const PROPOSAL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["strategy", "loginUrl", "credentialDomains", "steps", "success", "check", "reason"],
  properties: {
    strategy: { type: "string", enum: ["form", "manual"] },
    loginUrl: { type: "string" },
    credentialDomains: { type: "array", items: { type: "string" } },
    steps: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "op",
          "target",
          "credential",
          "value",
          "key",
          "url",
          "urlIncludes",
          "optional",
          "timeoutMs",
          "reason",
        ],
        properties: {
          op: { type: "string", enum: ["goto", "click", "fill", "press", "waitFor", "handOver"] },
          target: {
            anyOf: [
              { type: "null" },
              {
                type: "object",
                additionalProperties: false,
                required: ["by", "value", "name"],
                properties: {
                  by: { type: "string", enum: ["css", "role", "label", "placeholder", "text"] },
                  value: { type: "string" },
                  name: nullable("string"),
                },
              },
            ],
          },
          credential: { type: ["string", "null"], enum: ["username", "password", "totp", null] },
          value: nullable("string"),
          key: { type: ["string", "null"], enum: ["Enter", "Tab", "Escape", "Space", null] },
          url: nullable("string"),
          urlIncludes: nullable("string"),
          optional: { type: "boolean" },
          timeoutMs: nullable("integer"),
          reason: nullable("string"),
        },
      },
    },
    success: {
      type: "object",
      additionalProperties: false,
      required: Object.keys(PAGE_CHECK_PROPS),
      properties: PAGE_CHECK_PROPS,
    },
    check: {
      type: "object",
      additionalProperties: false,
      required: [...Object.keys(PAGE_CHECK_PROPS), "mode", "url", "status"],
      properties: {
        ...PAGE_CHECK_PROPS,
        mode: { type: "string", enum: ["http", "browser"] },
        url: { type: "string" },
        status: nullable("integer"),
      },
    },
    reason: { type: "string" },
  },
};

type ProposedTarget = { by: string; value: string; name: string | null } | null;
type ProposedStep = {
  op: string;
  target: ProposedTarget;
  credential: string | null;
  value: string | null;
  key: string | null;
  url: string | null;
  urlIncludes: string | null;
  optional: boolean;
  timeoutMs: number | null;
  reason: string | null;
};
type ProposedCheck = {
  urlExcludes: string[];
  urlIncludes: string | null;
  selector: string | null;
  pattern: string | null;
  cookie: string | null;
};
type Proposal = {
  strategy: "form" | "manual";
  loginUrl: string;
  credentialDomains: string[];
  steps: ProposedStep[];
  success: ProposedCheck;
  check: ProposedCheck & { mode: "http" | "browser"; url: string; status: number | null };
  reason: string;
};

const compact = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(
    Object.entries(o).filter(
      ([, v]) => v !== null && v !== undefined && !(Array.isArray(v) && v.length === 0),
    ),
  );

function toTarget(t: ProposedTarget): Target | undefined {
  if (!t) return undefined;
  switch (t.by) {
    case "css":
      return { css: t.value };
    case "role":
      return { role: t.value as never, ...(t.name ? { name: t.name } : {}) };
    case "label":
      return { label: t.value };
    case "placeholder":
      return { placeholder: t.value };
    default:
      return { text: t.value };
  }
}

/** The model's answer as a definition (unvalidated: `saveSiteVersion` checks it). */
export function proposalToDefinition(p: Proposal): Record<string, unknown> {
  const steps = p.steps.map((s) =>
    compact({
      op: s.op,
      target: s.op === "goto" || s.op === "handOver" ? undefined : toTarget(s.target),
      credential: s.op === "fill" ? s.credential : undefined,
      value: s.op === "fill" && !s.credential ? s.value : undefined,
      key: s.op === "press" ? s.key : undefined,
      url: s.op === "goto" ? s.url : undefined,
      urlIncludes: s.op === "waitFor" ? s.urlIncludes : undefined,
      optional: s.op === "click" && s.optional ? true : undefined,
      timeoutMs:
        s.op === "waitFor" && s.timeoutMs
          ? Math.min(60_000, Math.max(500, s.timeoutMs))
          : undefined,
      reason: s.op === "handOver" ? (s.reason ?? "Finish signing in") : undefined,
    }),
  );
  return compact({
    version: 1,
    strategy: p.strategy,
    loginUrl: p.loginUrl,
    credentialDomains: p.credentialDomains,
    steps,
    success: compact({ ...p.success }),
    check: compact({ ...p.check }),
  });
}

/** Hosts of the pages a run saw (from its `pages` observations). */
function observedHosts(pages: unknown[]): string[] {
  const hosts = new Set<string>();
  for (const page of pages) {
    const url = (page as { url?: unknown } | null)?.url;
    if (typeof url !== "string") continue;
    try {
      hosts.add(new URL(url).hostname);
    } catch {
      // Not a URL.
    }
  }
  return [...hosts];
}

/**
 * Page text reaches the model, so a page could ask it to send the password somewhere else. An AI
 * draft may only type credentials on the site or on hosts the bridge actually visited.
 */
function refuseUnseenCredentialDomains(
  definition: Record<string, unknown>,
  siteDomains: string[],
  hosts: string[],
) {
  const parsed = parseDefinition(definition);
  if (!parsed.ok) return; // saveSiteVersion reports what's wrong.
  const unseen = unobservedCredentialDomains(parsed.definition, siteDomains, hosts);
  if (unseen.length) {
    throw new ValidationError(
      `The AI draft would type credentials on ${unseen.join(", ")}, which no inspected page was on; it was refused`,
    );
  }
}

type ProposerInput = {
  site: { name: string; startUrl: string; domains: string[] };
  pages: unknown[];
  authRequests?: unknown[];
  current?: Record<string, unknown> | null;
  attempt?: { error: string | null; log: string[]; pages: unknown[]; check: unknown } | null;
};

function proposerPrompt(input: ProposerInput): string {
  const parts = [
    `Site: ${input.site.name}`,
    `Domains: ${input.site.domains.join(", ")}`,
    `Start URL: ${stripUrl(input.site.startUrl)}`,
    "",
    "Pages seen while looking for the sign-in (value-free outlines):",
  ];
  for (const p of input.pages as { role: string; outline: string }[]) {
    parts.push(`--- ${p.role} ---`, p.outline);
  }
  if (input.authRequests?.length) {
    parts.push("", "Sign-in related requests (no values):");
    for (const r of input.authRequests as {
      method: string;
      url: string;
      status: number | null;
    }[]) {
      parts.push(`- ${r.method} ${r.url} → ${r.status ?? "?"}`);
    }
  }
  if (input.current) {
    parts.push("", "Current definition:", JSON.stringify(input.current, null, 2));
  }
  if (input.attempt) {
    parts.push("", "What happened when signing in with it:");
    for (const line of input.attempt.log.slice(-25)) parts.push(`- ${line}`);
    if (input.attempt.error) parts.push(`Result: ${input.attempt.error}`);
    if (input.attempt.check) parts.push(`Check: ${JSON.stringify(input.attempt.check)}`);
    for (const p of input.attempt.pages as { role: string; outline: string }[]) {
      parts.push(`--- ${p.role} ---`, p.outline);
    }
  }
  parts.push("", input.current ? "Write a corrected definition." : "Write the definition.");
  return parts.join("\n");
}

type ChatResponse = {
  choices?: { message?: { content?: string | null } }[];
  usage?: Record<string, unknown>;
  error?: { message?: string };
};

async function callProposer(
  scope: WorkspaceScope,
  llm: LlmConfig,
  input: ProposerInput,
): Promise<{
  definition: AuthDefinition | null;
  reason: string;
  error: string | null;
  aiCallId: string;
}> {
  const body = {
    model: llm.model,
    messages: [
      { role: "system", content: PROPOSER_SYSTEM },
      { role: "user", content: proposerPrompt(input) },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { name: "sign_in_definition", strict: true, schema: PROPOSAL_SCHEMA },
    },
    reasoning: { effort: "medium" },
    provider: { require_parameters: true },
  };
  const started = Date.now();
  const fetchFn = llm.fetch ?? (globalThis.fetch as FetchFn);
  let response: unknown = null;
  let usage: unknown = null;
  let error: string | null = null;
  let definition: AuthDefinition | null = null;
  let reason = "";
  try {
    const res = await fetchFn(`${llm.baseUrl ?? "https://openrouter.ai/api/v1"}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${llm.apiKey}`,
        "content-type": "application/json",
        "x-title": "Scrapbook",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(llm.timeoutMs ?? 90_000),
    });
    const json = (await res.json().catch(() => null)) as ChatResponse | null;
    response = json;
    usage = json?.usage ?? null;
    if (!res.ok || !json) {
      error = `The model API answered ${res.status}: ${json?.error?.message ?? res.statusText}`;
    } else {
      const content = json.choices?.[0]?.message?.content ?? "";
      const proposal = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, "")) as Proposal;
      reason = typeof proposal.reason === "string" ? proposal.reason.slice(0, 500) : "";
      definition = proposalToDefinition(proposal) as unknown as AuthDefinition;
    }
  } catch (e) {
    error = `The model API call failed: ${errorText(e)}`;
  }
  const call = await scope.insert(schema.aiCalls, {
    purpose: "site-auth",
    model: llm.model,
    request: body,
    response,
    error,
    durationMs: Date.now() - started,
    usage,
  });
  return { definition, reason, error, aiCallId: call.id };
}

/**
 * Asks the AI proposer for a draft definition, from the latest inspection's page outlines and,
 * with `runId`, what happened in that sign-in. The draft still has to pass a sign-in.
 */
export async function proposeSiteDefinition(
  scope: WorkspaceScope,
  siteId: string,
  input: { runId?: string | null; versionId?: string | null },
  deps: { llm?: LlmConfig | null },
): Promise<SiteAuthVersion> {
  const why = await aiUnavailable(scope, deps.llm);
  if (why) throw new ValidationError(why);
  const site = await requireSite(scope, siteId);
  const { startUrl, domains } = siteConfigOf(site);
  const [inspection] = await scope.findMany(schema.siteRuns, {
    where: and(
      eq(schema.siteRuns.connectorId, siteId),
      eq(schema.siteRuns.kind, "inspect"),
      eq(schema.siteRuns.status, "succeeded"),
    ),
    orderBy: desc(schema.siteRuns.createdAt),
    limit: 1,
  });
  let attempt: ProposerInput["attempt"] = null;
  let versionId = input.versionId ?? null;
  if (input.runId) {
    const run = await scope.findById(schema.siteRuns, input.runId);
    if (!run || run.connectorId !== siteId || run.kind !== "login")
      throw new NotFoundError("Run not found");
    const obs = run.observations as { pages?: unknown[]; check?: unknown };
    attempt = {
      error: run.error,
      log: (run.log as LogEntry[]).map((l) => `${l.level}: ${l.message}`),
      pages: obs.pages ?? [],
      check: obs.check ?? null,
    };
    versionId ??= run.authVersionId;
  }
  if (!inspection && !attempt) {
    throw new ValidationError("Inspect the site first, so the proposer has pages to look at");
  }
  const current = versionId
    ? ((await scope.findById(schema.siteAuthVersions, versionId))?.definition ?? null)
    : null;
  const obs = (inspection?.observations ?? {}) as { pages?: unknown[]; authRequests?: unknown[] };
  const proposal = await callProposer(scope, deps.llm!, {
    site: { name: site.name, startUrl, domains },
    pages: obs.pages ?? [],
    authRequests: obs.authRequests,
    current,
    attempt,
  });
  if (!proposal.definition) {
    throw new ValidationError(`The AI proposal was unusable: ${proposal.error ?? "no answer"}`);
  }
  refuseUnseenCredentialDomains(
    proposal.definition,
    domains,
    observedHosts([...(obs.pages ?? []), ...(attempt?.pages ?? [])]),
  );
  return saveSiteVersion(scope, siteId, {
    definition: proposal.definition,
    source: "ai",
    note: proposal.reason || (attempt ? "AI revision after a failed sign-in" : "AI proposal"),
    aiCallId: proposal.aiCallId,
  });
}
