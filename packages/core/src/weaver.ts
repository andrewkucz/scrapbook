/**
 * Scrape Weaver (ADR 0038, 0039): where websites, their sign-ins and sessions, the bridge and
 * OAuth tokens live. The hub knows only Weaver's URL (`SCRAPE_WEAVER_URL`). Each workspace
 * pairs with a Weaver account on Weaver's own page and keeps the scoped token it gets as its
 * **grant**: an account with provider `scrape-weaver`. That token can use only the connections
 * the person shared with the workspace. The hub never holds a password, a cookie or a refresh
 * token: accounts store only a Weaver connection id.
 */
import type { AccountRef, Credential, CredentialResolver } from "@scrapbook/connectors";
import { schema } from "@scrapbook/db";
import {
  type FetchLike,
  WeaverError,
  type WeaverClient,
  connectionFetch,
  createWeaverClient,
} from "@scrapeloom/client";
import { desc, eq } from "drizzle-orm";

import { ConflictError, NotFoundError, ValidationError } from "./errors";
import type { WorkspaceScope } from "./scope";
import type { SecretBox } from "./secrets";

export { WeaverError, connectionFetch };
export type {
  Capability as WeaverCapability,
  Connection as WeaverConnection,
  ConnectSession as WeaverConnectSession,
  Site as WeaverSite,
  WeaverClient,
} from "@scrapeloom/client";

type AccountRow = typeof schema.accounts.$inferSelect;

/**
 * The provider key of a workspace's grant. Connector keys can't contain `-`, so no connector,
 * destination or lookup can ever ask for it.
 */
export const WEAVER_GRANT_PROVIDER = "scrape-weaver";

/** The Scrape Weaver server the hub uses: its URL, and a client without a token (to pair). */
export type WeaverServer = {
  url: string;
  /** Seals the grants and the pairing poll tokens. */
  box: SecretBox;
  fetch?: FetchLike;
  /** No token: only `connectSessions` work, to pair a workspace. */
  client: WeaverClient;
};

/** A workspace's Weaver: a client with the workspace's grant (its scoped token). */
export type Weaver = {
  client: WeaverClient;
  /** The server's public URL, for links to its pages. */
  url: string;
  /** The grant's account id. */
  grantId: string;
};

export const WEAVER_NOT_CONFIGURED = "Scrape Weaver isn't set up here: set SCRAPE_WEAVER_URL";
export const WEAVER_NOT_CONNECTED =
  "Scrape Weaver isn't connected for this workspace: connect it in Workspace settings";
export const WEAVER_DISCONNECTED =
  "Scrape Weaver disconnected this workspace: connect it again in Workspace settings";

/** The hub's Weaver server, or null when it isn't configured (websites and OAuth are then off). */
export function createWeaverServer(config: {
  url?: string | null;
  box: SecretBox;
  fetch?: FetchLike;
}): WeaverServer | null {
  const url = config.url?.trim().replace(/\/+$/, "");
  if (!url) return null;
  return {
    url,
    box: config.box,
    fetch: config.fetch,
    client: createWeaverClient({ url, fetch: config.fetch }),
  };
}

export function requireWeaverServer(server: WeaverServer | null | undefined): WeaverServer {
  if (!server) throw new ConflictError(WEAVER_NOT_CONFIGURED);
  return server;
}

/** The workspace's grant row (connected or revoked), if it has one. */
export async function weaverGrantRow(scope: WorkspaceScope): Promise<AccountRow | null> {
  const [row] = await scope.findMany(schema.accounts, {
    where: eq(schema.accounts.provider, WEAVER_GRANT_PROVIDER),
    orderBy: desc(schema.accounts.createdAt),
    limit: 1,
  });
  return row ?? null;
}

/**
 * The only reader of a workspace's grant: its scoped token, as a bearer credential. The
 * general `AccountCredentialResolver` refuses grant rows, so no destination, importer or lookup
 * can send the token anywhere but Scrape Weaver.
 */
export class WeaverGrantResolver implements CredentialResolver {
  constructor(
    private readonly scope: WorkspaceScope,
    private readonly box: SecretBox,
  ) {}

  async resolve(ref: AccountRef): Promise<Credential> {
    if (ref.workspaceId !== this.scope.workspaceId || ref.provider !== WEAVER_GRANT_PROVIDER) {
      throw new NotFoundError("Account not found");
    }
    const row = await this.scope.findById(schema.accounts, ref.accountId);
    if (!row || row.provider !== WEAVER_GRANT_PROVIDER)
      throw new NotFoundError("Account not found");
    if (row.credentialType !== "bearer") throw new ConflictError(WEAVER_DISCONNECTED);
    const credential = this.box.open<Credential>(row.credentials);
    if (credential.type !== "bearer") throw new ConflictError(WEAVER_DISCONNECTED);
    return credential;
  }
}

/** Weaver turned the grant's token away: the workspace has to pair again. */
export async function markWeaverDisconnected(scope: WorkspaceScope, grantId: string) {
  await scope.update(schema.accounts, grantId, { credentialType: "revoked" });
}

/**
 * The workspace's Weaver: a client with its grant. Fails with a `ConflictError` saying what to
 * do when Weaver isn't set up, the workspace isn't paired, or Weaver disconnected it. A 401
 * from Weaver on any later call marks the grant revoked.
 */
export async function weaverFor(
  scope: WorkspaceScope,
  server: WeaverServer | null | undefined,
): Promise<Weaver> {
  const s = requireWeaverServer(server);
  const row = await weaverGrantRow(scope);
  if (!row) throw new ConflictError(WEAVER_NOT_CONNECTED);
  const credential = await new WeaverGrantResolver(scope, s.box).resolve({
    workspaceId: scope.workspaceId,
    provider: WEAVER_GRANT_PROVIDER,
    accountId: row.id,
  });
  const token = (credential as Extract<Credential, { type: "bearer" }>).token;
  const base: FetchLike = s.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const client = createWeaverClient({
    url: s.url,
    token,
    fetch: async (input, init) => {
      const res = await base(input, init);
      // The grant was revoked in Weaver (or its user lost access): pair again.
      if (res.status === 401) await markWeaverDisconnected(scope, row.id).catch(() => undefined);
      return res;
    },
  });
  return { client, url: s.url, grantId: row.id };
}

/** The workspace's Weaver, or null when it isn't set up or connected. */
export async function maybeWeaverFor(
  scope: WorkspaceScope,
  server: WeaverServer | null | undefined,
): Promise<Weaver | null> {
  try {
    return await weaverFor(scope, server);
  } catch (e) {
    if (e instanceof ConflictError) return null;
    throw e;
  }
}

/** Why the workspace can't use Weaver right now, or null when it can. */
export async function weaverProblem(
  scope: WorkspaceScope,
  server: WeaverServer | null | undefined,
): Promise<string | null> {
  try {
    await weaverFor(scope, server);
    return null;
  } catch (e) {
    if (e instanceof ConflictError) return e.message;
    throw e;
  }
}

/** A Weaver error as the hub's own, so the API answers with the right status and message. */
export function fromWeaverError(e: unknown): unknown {
  if (!(e instanceof WeaverError)) return e;
  switch (e.code) {
    case "NOT_FOUND":
      return new NotFoundError(e.message);
    case "CONFLICT":
      return new ConflictError(e.message);
    case "UNAUTHENTICATED":
      return new ConflictError(WEAVER_DISCONNECTED);
    case "NOT_ALLOWED":
      return new ConflictError(`Scrape Weaver didn't allow it: ${e.message}`);
    case "BAD_REQUEST":
      return new ValidationError(
        e.message,
        (e.issues ?? []).map((i) => ({ field: i.path || null, message: i.message })),
      );
    default:
      return new ValidationError(e.message);
  }
}

/** Runs a Weaver call; its errors become the hub's (404 → not found, 409 → conflict, …). */
export async function viaWeaver<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    throw fromWeaverError(e);
  }
}
