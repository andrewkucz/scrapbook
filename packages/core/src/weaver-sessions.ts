/**
 * Scrape Weaver connect sessions (ADR 0039). Every step the person takes happens on Weaver's
 * own pages; the hub starts a session, sends the person to its `url`, and polls it.
 *
 * - **Pairing** (`pairWeaver`) makes a session without a token. Once the person allows it in
 *   Weaver, the poll answers with a scoped token, once: it's sealed into the workspace's grant
 *   (an account with provider `scrape-weaver`).
 * - **Connecting** (`connectAccounts`) makes a session with the grant: connect or pick OAuth
 *   accounts, pick or add a website's logins, or sign a login in again. Once it completes, the
 *   connections the person shared are linked as accounts in the workspace the session row
 *   belongs to. Linking twice does nothing. A shared connection that can't be used here (an
 *   OAuth account of another app, say) is given back to Weaver, and the session says why.
 *
 * Sessions in progress are `weaver_sessions` rows, read through the workspace's scope, so a
 * session started in one workspace can't be read, cancelled or completed from another. A
 * settled row never changes again. Unsettled rows are polled whenever they're read, and by
 * `sweepWeaverSessions` (a cron job), so a session completed in Weaver is always linked or given
 * back, even if nobody watches it.
 */
import type { WeaverSession, WeaverSessionStarted, WeaverStatus } from "@scrapbook/contract";
import { type Database, schema } from "@scrapbook/db";
import type {
  ConnectSession,
  ConnectSessionCreated,
  ConnectWant,
  Connection,
  Site as WeaverSiteFull,
} from "@scrapeloom/client";
import { and, eq, inArray, isNotNull, isNull, lt } from "drizzle-orm";

import {
  linkWeaverConnection,
  markConnectionRemoved,
  releaseUnused,
  removedMessage,
  weaverCredentialOf,
} from "./accounts";
import { connectorApiHost, connectorWeaverApp } from "./connectors";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { defineJob } from "./jobs";
import { oauthSuggestionFor } from "./oauth";
import { WorkspaceScope } from "./scope";
import type { SecretBox } from "./secrets";
import { linkWeaverSite, siteConfigOf } from "./sites";
import {
  WEAVER_GRANT_PROVIDER,
  type Weaver,
  WeaverError,
  type WeaverServer,
  fromWeaverError,
  requireWeaverServer,
  viaWeaver,
  weaverFor,
  weaverGrantRow,
} from "./weaver";

type SessionRow = typeof schema.weaverSessions.$inferSelect;
type ConnectorRow = typeof schema.connectors.$inferSelect;
type AccountRow = typeof schema.accounts.$inferSelect;

/** What a session's result is for, kept on its row. */
export type WeaverSessionTarget =
  | { kind: "pair" }
  /** `app`: the Weaver app asked for (the one the connector's accounts use). */
  | { kind: "oauth"; connectorId: string; label?: string; app?: string }
  /** `siteId` null: a new website. */
  | { kind: "site"; siteId: string | null }
  | { kind: "repair"; accountId: string };

type Skipped = { label: string; reason: string };

type SessionResult = {
  accountIds?: string[];
  siteId?: string | null;
  user?: string;
  /** Connections shared but not used here, and why; they were given back to Weaver. */
  skipped?: Skipped[];
  /** Pairing: when Weaver first answered "completed" without the token. */
  tokenMissingAt?: string;
};

export type WeaverDeps = { box: SecretBox; weaver?: WeaverServer | null };

const SETTLED = new Set(["completed", "declined", "failed", "expired", "cancelled"]);
/** How long a poll waits for a change: under oRPC's and proxies' patience. */
export const WEAVER_POLL_WAIT_S = 15;
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * Pairing: how long a "completed" answer without the token waits for the poll that got it to
 * save it, before the pairing fails.
 */
export const WEAVER_TOKEN_GRACE_MS = 5_000;
const PAIR_AGAIN =
  "Scrape Weaver allowed it, but its one-time token went to a request that didn't finish. Pair again (you can revoke the unused one in Scrape Weaver › Settings › Connected apps)";
const STALE = "Scrape Weaver doesn't know this session any more: start again";

const isSettled = (status: string) => SETTLED.has(status);

async function toSession(scope: WorkspaceScope, row: SessionRow): Promise<WeaverSession> {
  const result = (row.result ?? {}) as SessionResult;
  const ids = result.accountIds ?? [];
  const accounts = ids.length
    ? await scope.findMany(schema.accounts, { where: inArray(schema.accounts.id, ids) })
    : [];
  return {
    id: row.id,
    purpose: row.purpose === "pair" ? "pair" : "connect",
    status: row.status as WeaverSession["status"],
    url: row.url,
    code: row.code,
    waitingFor: row.waitingFor,
    error: row.error,
    expiresAt: row.expiresAt.toISOString(),
    accounts: accounts.map((a) => ({ id: a.id, provider: a.provider, label: a.label })),
    siteId: result.siteId ?? null,
    skipped: result.skipped ?? [],
  };
}

const started = (row: SessionRow): WeaverSessionStarted => ({
  sessionId: row.id,
  url: row.url,
  code: row.code,
  expiresAt: row.expiresAt.toISOString(),
});

async function insertSession(
  scope: WorkspaceScope,
  input: {
    userId: string;
    purpose: "pair" | "connect";
    created: ConnectSessionCreated;
    pollToken: string | null;
    grantId: string | null;
    target: WeaverSessionTarget;
  },
): Promise<SessionRow> {
  // Settled sessions are only history; a week is plenty. Unsettled ones wait for the sweep.
  await scope.db
    .delete(schema.weaverSessions)
    .where(
      scope.where(
        schema.weaverSessions,
        and(
          lt(schema.weaverSessions.createdAt, new Date(Date.now() - KEEP_MS)),
          isNotNull(schema.weaverSessions.settledAt),
        ),
      ),
    );
  const { created } = input;
  return scope.insert(schema.weaverSessions, {
    userId: input.userId,
    purpose: input.purpose,
    weaverSessionId: created.id,
    pollToken: input.pollToken,
    grantId: input.grantId,
    target: input.target,
    status: created.status,
    url: created.url,
    code: created.code,
    waitingFor: created.waitingFor,
    error: created.error,
    expiresAt: new Date(created.expiresAt),
  });
}

/** Only an unsettled row changes: a settled one is final, whatever a slower poll heard. */
const unsettled = (scope: WorkspaceScope, id: string) =>
  scope.where(
    schema.weaverSessions,
    and(eq(schema.weaverSessions.id, id), isNull(schema.weaverSessions.settledAt)),
  );

async function current(scope: WorkspaceScope, row: SessionRow): Promise<SessionRow> {
  return (await scope.findById(schema.weaverSessions, row.id)) ?? row;
}

async function settle(
  scope: WorkspaceScope,
  row: SessionRow,
  patch: { status: string; error?: string | null; result?: SessionResult },
): Promise<SessionRow> {
  const [updated] = await scope.db
    .update(schema.weaverSessions)
    .set({
      status: patch.status,
      error: patch.error ?? null,
      waitingFor: null,
      pollToken: null,
      settledAt: new Date(),
      ...(patch.result ? { result: patch.result } : {}),
    })
    .where(unsettled(scope, row.id))
    .returning();
  return updated ?? current(scope, row);
}

/** A change short of settling: also refused once the row has settled. */
async function progress(
  scope: WorkspaceScope,
  row: SessionRow,
  patch: {
    status: string;
    waitingFor?: string | null;
    error?: string | null;
    result?: SessionResult;
  },
): Promise<SessionRow> {
  const [updated] = await scope.db
    .update(schema.weaverSessions)
    .set({
      status: patch.status,
      waitingFor: patch.waitingFor ?? null,
      error: patch.error ?? null,
      ...(patch.result ? { result: patch.result } : {}),
    })
    .where(unsettled(scope, row.id))
    .returning();
  return updated ?? current(scope, row);
}

/** The row, locked for the rest of the transaction, so two polls can't complete it twice. */
async function lockSession(scope: WorkspaceScope, id: string): Promise<SessionRow | null> {
  const [row] = await scope.db
    .select()
    .from(schema.weaverSessions)
    .where(scope.where(schema.weaverSessions, eq(schema.weaverSessions.id, id)))
    .for("update");
  return row ?? null;
}

// ---------- Pairing ----------

/**
 * Starts pairing the workspace with a Weaver account: Weaver shows the person `client` (marked
 * "not verified") and the code, and asks them to allow it. Refused while the workspace is
 * connected.
 */
export async function pairWeaver(
  scope: WorkspaceScope,
  server: WeaverServer | null | undefined,
  input: { userId: string; workspaceName: string },
): Promise<WeaverSessionStarted> {
  const s = requireWeaverServer(server);
  const grant = await weaverGrantRow(scope);
  if (grant?.credentialType === "bearer") {
    throw new ConflictError(
      "This workspace is already connected to Scrape Weaver; disconnect it first",
    );
  }
  const created = await viaWeaver(() =>
    s.client.connectSessions.create({
      client: { name: "scrapbook", detail: input.workspaceName.slice(0, 200) },
    }),
  );
  if (!created.pollToken) throw new ValidationError("Scrape Weaver didn't return a poll token");
  const row = await insertSession(scope, {
    userId: input.userId,
    purpose: "pair",
    created,
    pollToken: s.box.seal(created.pollToken),
    grantId: null,
    target: { kind: "pair" },
  });
  return started(row);
}

async function completePairing(
  scope: WorkspaceScope,
  server: WeaverServer,
  row: SessionRow,
  session: ConnectSession,
): Promise<SessionRow> {
  const token = session.token;
  if (!token) {
    // Weaver sends the token once. Another poll may have it and be saving it now: give that a
    // moment. Otherwise it went to a request that failed, and only pairing again helps.
    return scope.transaction(async (tx) => {
      const locked = await lockSession(tx, row.id);
      if (!locked || isSettled(locked.status)) return locked ?? row;
      const since = (locked.result as SessionResult | null)?.tokenMissingAt;
      if (since && Date.now() - Date.parse(since) >= WEAVER_TOKEN_GRACE_MS) {
        return settle(tx, locked, { status: "failed", error: PAIR_AGAIN });
      }
      return progress(tx, locked, {
        status: "working",
        ...(since ? {} : { result: { tokenMissingAt: new Date().toISOString() } }),
      });
    });
  }
  const user = session.user?.email ?? session.user?.name ?? "Scrape Weaver";
  return scope.transaction(async (tx) => {
    const locked = await lockSession(tx, row.id);
    if (!locked || isSettled(locked.status)) return locked ?? row;
    // One grant per workspace: a revoked one (or one a racing pairing stored) is replaced.
    await tx.db
      .delete(schema.accounts)
      .where(tx.where(schema.accounts, eq(schema.accounts.provider, WEAVER_GRANT_PROVIDER)));
    await tx.insert(schema.accounts, {
      provider: WEAVER_GRANT_PROVIDER,
      label: user,
      credentialType: "bearer",
      credentials: server.box.seal({ type: "bearer", token }),
    });
    return settle(tx, locked, { status: "completed", result: { user } });
  });
}

// ---------- Connecting accounts ----------

export type ConnectInput =
  | { kind: "oauth"; connectorId: string; label?: string }
  | { kind: "site"; siteId: string }
  | { kind: "newSite"; name?: string; startUrl?: string }
  | { kind: "repair"; accountId: string };

async function requireConnector(scope: WorkspaceScope, id: string): Promise<ConnectorRow> {
  const row = await scope.findById(schema.connectors, id);
  if (!row || row.kind === "site") throw new NotFoundError("Connector not found");
  return row;
}

async function requireSiteRow(scope: WorkspaceScope, id: string): Promise<ConnectorRow> {
  const row = await scope.findById(schema.connectors, id);
  if (!row || row.kind !== "site") throw new NotFoundError("Website not found");
  return row;
}

/**
 * The Weaver OAuth app this connector's accounts belong to: pinned on the connector by its
 * first link (or by the 0039 migration), else read from its accounts, current or removed.
 */
async function knownApp(
  scope: WorkspaceScope,
  box: SecretBox,
  weaver: Weaver,
  connector: ConnectorRow,
): Promise<string | undefined> {
  const pinned = connectorWeaverApp(connector);
  if (pinned) return pinned;
  const rows = await scope.findMany(schema.accounts, {
    where: and(
      eq(schema.accounts.provider, connector.provider),
      inArray(schema.accounts.credentialType, ["weaver", "removed"]),
    ),
  });
  const credentials = rows
    .map((r) => weaverCredentialOf(r, box))
    .filter((c) => c?.kind === "oauth");
  const stored = credentials.find((c) => c?.appId)?.appId;
  if (stored) return stored;
  // Links made before 0039 don't say: ask Weaver, for the ones it still shares.
  for (const credential of credentials) {
    try {
      const connection = await weaver.client.connections.get(credential!.connectionId);
      if (connection.app) return connection.app.id;
    } catch {
      // Not shared with this grant, or gone: try the next one.
    }
  }
  return undefined;
}

async function oauthTarget(
  scope: WorkspaceScope,
  box: SecretBox,
  weaver: Weaver,
  connector: ConnectorRow,
  label: string | undefined,
): Promise<{ want: ConnectWant; target: WeaverSessionTarget }> {
  const app = await knownApp(scope, box, weaver, connector);
  const suggest = oauthSuggestionFor(connector, connectorApiHost(connector));
  return {
    want: {
      kind: "oauth",
      ...(app ? { app } : {}),
      ...(label ? { label } : {}),
      ...(suggest ? { suggest } : {}),
    },
    target: {
      kind: "oauth",
      connectorId: connector.id,
      ...(label ? { label } : {}),
      ...(app ? { app } : {}),
    },
  };
}

function newSiteWant(input: { name?: string; startUrl?: string }): ConnectWant {
  if (!input.startUrl) return { kind: "site" };
  let name = input.name?.trim();
  if (!name) {
    try {
      name = new URL(input.startUrl).hostname;
    } catch {
      return { kind: "site" };
    }
  }
  return { kind: "site", suggest: { name, startUrl: input.startUrl } };
}

/** What to ask Weaver for, and what the result is for here. */
async function wantFor(
  scope: WorkspaceScope,
  box: SecretBox,
  weaver: Weaver,
  input: ConnectInput,
): Promise<{ want: ConnectWant; target: WeaverSessionTarget }> {
  switch (input.kind) {
    case "oauth": {
      const connector = await requireConnector(scope, input.connectorId);
      return oauthTarget(scope, box, weaver, connector, input.label?.trim() || undefined);
    }
    case "site": {
      const site = await requireSiteRow(scope, input.siteId);
      return {
        want: { kind: "site", site: siteConfigOf(site).weaverSiteId },
        target: { kind: "site", siteId: site.id },
      };
    }
    case "newSite":
      return { want: newSiteWant(input), target: { kind: "site", siteId: null } };
    case "repair": {
      const account = await scope.findById(schema.accounts, input.accountId);
      if (!account || account.provider === WEAVER_GRANT_PROVIDER) {
        throw new NotFoundError("Account not found");
      }
      if (account.credentialType === "weaver") {
        const credential = weaverCredentialOf(account, box)!;
        return {
          want: { kind: "repair", connection: credential.connectionId },
          target: { kind: "repair", accountId: account.id },
        };
      }
      if (account.credentialType === "removed") return reconnectWant(scope, box, weaver, account);
      throw new ValidationError(`"${account.label}" isn't a Scrape Weaver connection`);
    }
  }
}

/** A connection Weaver no longer shares can't be repaired: connect it (or another) again. */
async function reconnectWant(
  scope: WorkspaceScope,
  box: SecretBox,
  weaver: Weaver,
  account: AccountRow,
): Promise<{ want: ConnectWant; target: WeaverSessionTarget }> {
  const [connector] = await scope.findMany(schema.connectors, {
    where: eq(schema.connectors.provider, account.provider),
  });
  if (!connector) throw new ValidationError(removedMessage(account.label));
  if (connector.kind === "site") {
    return {
      want: { kind: "site", site: siteConfigOf(connector).weaverSiteId },
      target: { kind: "site", siteId: connector.id },
    };
  }
  return oauthTarget(scope, box, weaver, connector, account.label);
}

/**
 * Starts a connect session with the workspace's grant and returns Weaver's page for the
 * person. Poll it with `connectStatus`.
 */
export async function connectAccounts(
  scope: WorkspaceScope,
  deps: WeaverDeps,
  userId: string,
  input: ConnectInput,
): Promise<WeaverSessionStarted> {
  const weaver = await weaverFor(scope, deps.weaver);
  let { want, target } = await wantFor(scope, deps.box, weaver, input);
  let created: ConnectSessionCreated;
  try {
    created = await weaver.client.connectSessions.create({ want });
  } catch (e) {
    // Repairing a connection Weaver no longer shares: connect it again instead.
    if (!(e instanceof WeaverError && e.code === "NOT_FOUND" && target.kind === "repair")) {
      throw fromWeaverError(e);
    }
    const accountId = target.kind === "repair" ? target.accountId : "";
    await markConnectionRemoved(scope, accountId);
    const account = (await scope.findById(schema.accounts, accountId))!;
    ({ want, target } = await reconnectWant(scope, deps.box, weaver, account));
    created = await viaWeaver(() => weaver.client.connectSessions.create({ want }));
  }
  const row = await insertSession(scope, {
    userId,
    purpose: "connect",
    created,
    pollToken: null,
    grantId: weaver.grantId,
    target,
  });
  return started(row);
}

type SiteLogin = Connection & { site: NonNullable<Connection["site"]> };

/** What a completed session's connections become here. */
type Plan = {
  oauth: Connection[];
  oauthConnector: ConnectorRow | null;
  /** The connector's app, when this session's first account sets it. */
  pinApp: string | null;
  sites: SiteLogin[];
  newSites: Map<string, WeaverSiteFull>;
  skipped: { connection: Connection; reason: string }[];
};

/** Whether `host` is one of `domains`, or under one (each covers its subdomains, as in Weaver). */
function covers(domains: string[], host: string): boolean {
  return domains.some((d) => {
    const domain = d
      .trim()
      .toLowerCase()
      .replace(/^\*?\./, "")
      .replace(/\.$/, "");
    return !!domain && (host === domain || host.endsWith(`.${domain}`));
  });
}

/** Why an OAuth account can't be this connector's, or null when it can. */
function oauthProblem(
  connector: ConnectorRow,
  app: string | undefined,
  connection: Connection,
): string | null {
  if (app && connection.app?.id !== app) {
    return `It's an account of ${connection.app?.name ?? "another app"} in Scrape Weaver, not of the app ${connector.name}'s accounts use`;
  }
  const host = connectorApiHost(connector);
  if (!host) return `${connector.name} has no API URL to check the account against; set one first`;
  if (!covers(connection.domains, host)) {
    return `Its app in Scrape Weaver may not send tokens to ${host}; add ${host} to the app's API domains there`;
  }
  return null;
}

/**
 * Decides, before any transaction (it may ask Weaver), which shared connections are linked
 * and which are given back:
 * - OAuth sessions link the connector's accounts: the app it uses (when known), with tokens
 *   allowed to go to its API host. A Google account picked while connecting a to-do app isn't
 *   linked, so its token is never sent to the to-do app.
 * - Website sessions link logins of websites (adding the website here if it's new).
 * - Repairs link the repaired connection.
 * Anything else was shared by mistake.
 */
async function planConnect(
  scope: WorkspaceScope,
  box: SecretBox,
  weaver: Weaver,
  target: WeaverSessionTarget,
  connections: Connection[],
): Promise<Plan> {
  const plan: Plan = {
    oauth: [],
    oauthConnector: null,
    pinApp: null,
    sites: [],
    newSites: new Map(),
    skipped: [],
  };
  const skip = (connection: Connection, reason: string) =>
    plan.skipped.push({ connection, reason });

  let repairing: string | null = null;
  let repairKind: "site" | "oauth" | null = null;
  if (target.kind === "oauth") {
    const row = await scope.findById(schema.connectors, target.connectorId);
    plan.oauthConnector = row && row.kind !== "site" ? row : null;
  } else if (target.kind === "repair") {
    const account = await scope.findById(schema.accounts, target.accountId);
    const credential = account ? weaverCredentialOf(account, box) : null;
    repairing = credential?.connectionId ?? null;
    repairKind = credential?.kind ?? null;
    if (account && repairKind === "oauth") {
      const [row] = await scope.findMany(schema.connectors, {
        where: eq(schema.connectors.provider, account.provider),
      });
      plan.oauthConnector = row ?? null;
    }
  }
  let app =
    target.kind === "oauth" && plan.oauthConnector
      ? (target.app ?? (await knownApp(scope, box, weaver, plan.oauthConnector)))
      : undefined;

  const linked = await scope.findMany(schema.connectors, {
    where: eq(schema.connectors.kind, "site"),
  });
  const linkedSites = new Set(linked.map((r) => siteConfigOf(r).weaverSiteId));

  for (const connection of connections) {
    if (target.kind === "repair") {
      if (connection.id !== repairing) {
        skip(connection, "Only the account being signed in again was asked for");
        continue;
      }
      if (repairKind === "oauth") {
        if (!plan.oauthConnector) skip(connection, "Its app was deleted here");
        else plan.oauth.push(connection);
        continue;
      }
    }
    if (connection.kind === "oauth") {
      if (target.kind !== "oauth") {
        skip(connection, "An OAuth account wasn't asked for here");
        continue;
      }
      const connector = plan.oauthConnector;
      if (!connector) {
        skip(connection, "The app was deleted here while it was being connected");
        continue;
      }
      const problem = oauthProblem(connector, app, connection);
      if (problem) {
        skip(connection, problem);
        continue;
      }
      if (!app && connection.app) {
        app = connection.app.id;
        plan.pinApp = app;
      }
      plan.oauth.push(connection);
      continue;
    }
    if (target.kind === "oauth") {
      skip(connection, "A website login wasn't asked for here");
      continue;
    }
    if (!connection.site) {
      skip(connection, "It isn't a login of any website");
      continue;
    }
    const siteId = connection.site.id;
    if (!linkedSites.has(siteId) && !plan.newSites.has(siteId)) {
      try {
        plan.newSites.set(siteId, await weaver.client.sites.get(siteId));
      } catch (e) {
        if (!(e instanceof WeaverError && e.code === "NOT_FOUND")) throw fromWeaverError(e);
        skip(connection, "Scrape Weaver doesn't show its website to this workspace");
        continue;
      }
    }
    plan.sites.push(connection as SiteLogin);
  }
  return plan;
}

/** Links what a completed connect session shared, in the session row's workspace. */
async function completeConnect(
  scope: WorkspaceScope,
  deps: WeaverDeps,
  weaver: Weaver,
  row: SessionRow,
  session: ConnectSession,
): Promise<SessionRow> {
  const fresh = await current(scope, row);
  if (isSettled(fresh.status)) return fresh;
  const target = row.target as WeaverSessionTarget;
  const plan = await planConnect(scope, deps.box, weaver, target, session.connections);
  // Given back before the row settles: if Weaver can't be told, this poll fails and the next
  // one (or the sweep) tries again, so nothing stays shared without the hub knowing.
  await releaseUnused(
    scope,
    deps.box,
    weaver,
    plan.skipped.map((s) => s.connection.id),
  );

  return scope.transaction(async (tx) => {
    const locked = await lockSession(tx, row.id);
    if (!locked || isSettled(locked.status)) return locked ?? row;

    const accountIds: string[] = [];
    const connector = plan.oauthConnector
      ? await tx.findById(schema.connectors, plan.oauthConnector.id)
      : null;
    if (connector) {
      for (const connection of plan.oauth) {
        // Each account keeps its own label from Weaver (which applied the one asked for).
        const account = await linkWeaverConnection(tx, deps.box, {
          provider: connector.provider,
          connection,
        });
        accountIds.push(account.id);
      }
      if (plan.pinApp && !connectorWeaverApp(connector)) {
        await tx.update(schema.connectors, connector.id, {
          config: { ...(connector.config as object), weaverAppId: plan.pinApp },
        });
      }
    }
    const linkedBySite = new Map(
      (await tx.findMany(schema.connectors, { where: eq(schema.connectors.kind, "site") })).map(
        (r) => [siteConfigOf(r).weaverSiteId, r],
      ),
    );
    let siteId: string | null = null;
    for (const connection of plan.sites) {
      const site =
        linkedBySite.get(connection.site.id) ??
        (await linkWeaverSite(tx, plan.newSites.get(connection.site.id)!));
      linkedBySite.set(connection.site.id, site);
      siteId ??= site.id;
      const account = await linkWeaverConnection(tx, deps.box, {
        provider: site.provider,
        connection,
      });
      accountIds.push(account.id);
    }
    if (target.kind === "site" && target.siteId) siteId = target.siteId;
    const skipped = plan.skipped.map((s) => ({ label: s.connection.label, reason: s.reason }));
    return settle(tx, locked, {
      status: "completed",
      result: { accountIds, siteId, ...(skipped.length ? { skipped } : {}) },
    });
  });
}

// ---------- Polling ----------

/** Polls a session (waiting up to `wait` seconds for a change) and acts on its outcome. */
async function pollSession(
  scope: WorkspaceScope,
  deps: WeaverDeps,
  sessionId: string,
  purpose: "pair" | "connect",
  wait: number,
): Promise<WeaverSession> {
  const row = await scope.findById(schema.weaverSessions, sessionId);
  if (!row || row.purpose !== purpose) throw new NotFoundError("Session not found");
  if (isSettled(row.status)) return toSession(scope, row);
  const server = requireWeaverServer(deps.weaver);
  if (row.purpose === "pair" && !row.pollToken) {
    // Only a settled pairing loses its poll token; this one can't be asked about any more.
    return toSession(scope, await settle(scope, row, { status: "failed", error: PAIR_AGAIN }));
  }

  let weaver: Weaver | null = null;
  let session: ConnectSession;
  try {
    if (row.purpose === "pair") {
      session = await server.client.connectSessions.get(row.weaverSessionId, {
        wait,
        pollToken: server.box.open<string>(row.pollToken!),
      });
    } else {
      weaver = await weaverFor(scope, server);
      if (weaver.grantId !== row.grantId) {
        return toSession(
          scope,
          await settle(scope, row, {
            status: "failed",
            error: "The workspace's Scrape Weaver connection changed: start again",
          }),
        );
      }
      session = await weaver.client.connectSessions.get(row.weaverSessionId, { wait });
    }
  } catch (e) {
    if (e instanceof ConflictError) {
      return toSession(scope, await settle(scope, row, { status: "failed", error: e.message }));
    }
    if (e instanceof WeaverError && (e.code === "NOT_FOUND" || e.code === "UNAUTHENTICATED")) {
      const error = e.code === "NOT_FOUND" ? STALE : (fromWeaverError(e) as Error).message;
      return toSession(scope, await settle(scope, row, { status: "failed", error }));
    }
    throw fromWeaverError(e);
  }
  return toSession(scope, await apply(scope, deps, server, weaver, row, session));
}

async function apply(
  scope: WorkspaceScope,
  deps: WeaverDeps,
  server: WeaverServer,
  weaver: Weaver | null,
  row: SessionRow,
  session: ConnectSession,
): Promise<SessionRow> {
  if (session.status === "completed") {
    return row.purpose === "pair"
      ? completePairing(scope, server, row, session)
      : completeConnect(scope, deps, weaver ?? (await weaverFor(scope, server)), row, session);
  }
  if (isSettled(session.status)) {
    return settle(scope, row, { status: session.status, error: session.error });
  }
  return progress(scope, row, {
    status: session.status,
    waitingFor: session.waitingFor,
    error: session.error,
  });
}

/** A connect session, after waiting for a change; completed ones have linked their accounts. */
export async function connectStatus(
  scope: WorkspaceScope,
  deps: WeaverDeps,
  sessionId: string,
  opts: { wait?: number } = {},
): Promise<WeaverSession> {
  return pollSession(scope, deps, sessionId, "connect", opts.wait ?? WEAVER_POLL_WAIT_S);
}

/**
 * Cancels a session that hasn't settled (in Weaver too). One that completed in Weaver just
 * before is linked instead, and says so.
 */
export async function cancelWeaverSession(
  scope: WorkspaceScope,
  deps: WeaverDeps,
  sessionId: string,
): Promise<WeaverSession> {
  const row = await scope.findById(schema.weaverSessions, sessionId);
  if (!row) throw new NotFoundError("Session not found");
  if (isSettled(row.status)) return toSession(scope, row);
  const server = requireWeaverServer(deps.weaver);
  if (row.purpose === "pair" && !row.pollToken) {
    return toSession(scope, await settle(scope, row, { status: "cancelled" }));
  }
  try {
    let weaver: Weaver | null = null;
    let session: ConnectSession;
    if (row.purpose === "pair") {
      session = await server.client.connectSessions.cancel(row.weaverSessionId, {
        pollToken: server.box.open<string>(row.pollToken!),
      });
    } else {
      weaver = await weaverFor(scope, server);
      session = await weaver.client.connectSessions.cancel(row.weaverSessionId);
    }
    return toSession(scope, await apply(scope, deps, server, weaver, row, session));
  } catch (e) {
    const gone =
      e instanceof ConflictError ||
      (e instanceof WeaverError && (e.code === "NOT_FOUND" || e.code === "UNAUTHENTICATED"));
    if (!gone) throw fromWeaverError(e);
    return toSession(scope, await settle(scope, row, { status: "cancelled" }));
  }
}

/**
 * Polls every session nobody has asked about for a minute, in every workspace, so one that
 * completed in Weaver while no one watched (the tab was closed, the server restarted) is
 * linked or given back, and the rest settle when Weaver expires them.
 */
export async function sweepWeaverSessions(
  db: Database,
  deps: WeaverDeps,
  opts: { quietMs?: number; limit?: number; workspaceIds?: string[] } = {},
): Promise<{ checked: number; settled: number }> {
  if (!deps.weaver) return { checked: 0, settled: 0 };
  const quietSince = new Date(Date.now() - (opts.quietMs ?? 60_000));
  const rows = await db
    .select({
      id: schema.weaverSessions.id,
      workspaceId: schema.weaverSessions.workspaceId,
      purpose: schema.weaverSessions.purpose,
    })
    .from(schema.weaverSessions)
    .where(
      and(
        isNull(schema.weaverSessions.settledAt),
        lt(schema.weaverSessions.updatedAt, quietSince),
        opts.workspaceIds
          ? inArray(schema.weaverSessions.workspaceId, opts.workspaceIds)
          : undefined,
      ),
    )
    .orderBy(schema.weaverSessions.updatedAt)
    .limit(opts.limit ?? 100);
  let settled = 0;
  for (const row of rows) {
    try {
      const scope = new WorkspaceScope(db, row.workspaceId);
      const purpose = row.purpose === "pair" ? "pair" : "connect";
      const session = await pollSession(scope, deps, row.id, purpose, 0);
      if (isSettled(session.status)) settled++;
    } catch {
      // Weaver unreachable, say: the next sweep tries again.
    }
  }
  return { checked: rows.length, settled };
}

export const WEAVER_SWEEP_JOB = "weaver.sweep";

export function weaverSweepJob(db: Database, deps: WeaverDeps) {
  return defineJob<Record<string, never>, { checked: number; settled: number }>({
    name: WEAVER_SWEEP_JOB,
    cron: "*/5 * * * *",
    retryLimit: 0,
    handler: async () => sweepWeaverSessions(db, deps),
  });
}

// ---------- The workspace's connection ----------

/**
 * Whether the workspace is connected to Scrape Weaver, as which Weaver account, and (asked live)
 * what its grant covers. With `sessionId`, polls that pairing session first.
 */
export async function weaverStatus(
  scope: WorkspaceScope,
  deps: WeaverDeps,
  opts: { sessionId?: string; wait?: number } = {},
): Promise<WeaverStatus> {
  const server = deps.weaver;
  if (!server) return { configured: false, url: null, grant: null, session: null };
  const session = opts.sessionId
    ? await pollSession(scope, deps, opts.sessionId, "pair", opts.wait ?? WEAVER_POLL_WAIT_S)
    : null;
  let row = await weaverGrantRow(scope);
  let access: NonNullable<WeaverStatus["grant"]>["access"] = null;
  if (row?.credentialType === "bearer") {
    try {
      const me = await (await weaverFor(scope, server)).client.me();
      const granted = me.token?.scope;
      if (granted)
        access = { connections: granted.connections.length, maxEffect: granted.maxEffect };
    } catch {
      // Weaver unreachable: say what's stored. A 401 has marked the grant revoked.
    }
    row = await weaverGrantRow(scope);
  }
  return {
    configured: true,
    url: server.url,
    grant: row
      ? {
          state: row.credentialType === "bearer" ? "connected" : "disconnected",
          user: row.label,
          connectedAt: row.createdAt.toISOString(),
          access: row.credentialType === "bearer" ? access : null,
        }
      : null,
    session,
  };
}

/** Whether the workspace has a usable grant (no call to Weaver). */
export async function weaverConnected(scope: WorkspaceScope): Promise<boolean> {
  return (await weaverGrantRow(scope))?.credentialType === "bearer";
}

/**
 * Revokes the workspace's grant in Weaver (a 401 means it already was) and forgets it here.
 * Sessions in progress are cancelled here. Accounts and websites stay, unusable until the
 * workspace is connected again and they're connected again.
 */
export async function disconnectWeaver(scope: WorkspaceScope, deps: WeaverDeps): Promise<boolean> {
  const row = await weaverGrantRow(scope);
  if (!row) return true;
  if (row.credentialType === "bearer" && deps.weaver) {
    try {
      const weaver = await weaverFor(scope, deps.weaver);
      await weaver.client.grant.revoke();
    } catch (e) {
      const gone =
        e instanceof ConflictError ||
        (e instanceof WeaverError && (e.code === "UNAUTHENTICATED" || e.code === "NOT_FOUND"));
      if (!gone) {
        throw new ConflictError(
          `Couldn't reach Scrape Weaver to revoke this workspace's access: ${(e as Error).message}. Try again, or revoke it in Scrape Weaver (Settings › Connected apps)`,
        );
      }
    }
  }
  await scope.db
    .delete(schema.accounts)
    .where(scope.where(schema.accounts, eq(schema.accounts.provider, WEAVER_GRANT_PROVIDER)));
  await scope.db
    .update(schema.weaverSessions)
    .set({ status: "cancelled", pollToken: null, settledAt: new Date() })
    .where(scope.where(schema.weaverSessions, isNull(schema.weaverSessions.settledAt)));
  return true;
}
