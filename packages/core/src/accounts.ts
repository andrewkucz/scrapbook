/**
 * Connected accounts (ADR 0012, 0038, 0039): per-workspace credentials for external services,
 * encrypted at rest. The API never returns a secret; `CredentialResolver` is the only way to
 * read one.
 *
 * Website logins and OAuth accounts live in Scrape Weaver. Here they're `weaver` accounts that
 * hold only the connection's id: requests with a website login go through Weaver's proxy, and
 * an OAuth account's access token is asked for fresh on each use, with the workspace's grant.
 * A connection Weaver stops sharing with the workspace (404) turns the account `removed` until
 * it's connected again. The grant itself (provider `scrape-weaver`) is hidden here: only
 * `WeaverGrantResolver` reads it.
 */
import type { AccountRef, Credential, CredentialResolver } from "@scrapbook/connectors";
import type { Account, CredentialInput } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import { and, asc, count, eq, inArray, ne } from "drizzle-orm";

import { ConflictError, NotFoundError, ValidationError } from "./errors";
import type { WorkspaceScope } from "./scope";
import type { SecretBox } from "./secrets";
import {
  WEAVER_GRANT_PROVIDER,
  type Weaver,
  type WeaverConnection,
  WeaverError,
  type WeaverServer,
  connectionFetch,
  maybeWeaverFor,
  weaverFor,
} from "./weaver";

type AccountRow = typeof schema.accounts.$inferSelect;

/** A Scrape Weaver connection: a website login (`site`) or an OAuth account (`oauth`). */
export type WeaverCredential = {
  type: "weaver";
  connectionId: string;
  kind: "site" | "oauth";
  /** OAuth: the Weaver app the connection belongs to (absent in links made before 0039). */
  appId?: string | null;
};

/** What an account stores (sealed). */
export type StoredCredential = CredentialInput | WeaverCredential;

const RETIRED =
  "This account was stored before websites and OAuth moved to Scrape Weaver; delete it and connect it again";

/** Why a `removed` account can't be used. */
export const removedMessage = (label: string) =>
  `"${label}" was removed in Scrape Weaver, or isn't shared with this workspace any more: connect it again`;

/** Accounts whose sealed credential is a Weaver connection (usable or removed). */
const isWeaverType = (t: string) => t === "weaver" || t === "removed";

/** The grant isn't an account anyone picks: it never shows up or resolves through here. */
const notGrant = (row: AccountRow | null): row is AccountRow =>
  !!row && row.provider !== WEAVER_GRANT_PROVIDER;

function mask(secret: string): string {
  return secret.length <= 8 ? "••••" : `••••${secret.slice(-4)}`;
}

function hintFor(credential: StoredCredential): string {
  switch (credential.type) {
    case "apiKey":
      return `${credential.name} (${credential.in}): ${mask(credential.value)}`;
    case "bearer":
      return `Bearer ${mask(credential.token)}`;
    case "basic":
      return `${credential.username}: ••••`;
    case "hmac":
      return `Signing secret ${mask(credential.secret)}`;
    case "weaver":
      return credential.kind === "site"
        ? "Website login in Scrape Weaver"
        : "OAuth account in Scrape Weaver";
  }
}

/** The Weaver connection an account points at, or null for other accounts. */
export function weaverCredentialOf(row: AccountRow, box: SecretBox): WeaverCredential | null {
  if (!isWeaverType(row.credentialType)) return null;
  try {
    const credential = box.open<StoredCredential>(row.credentials);
    return credential.type === "weaver" ? credential : null;
  } catch {
    return null;
  }
}

async function usage(scope: WorkspaceScope, ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await scope.db
    .select({ id: schema.destinations.accountId, n: count() })
    .from(schema.destinations)
    .where(scope.where(schema.destinations, inArray(schema.destinations.accountId, ids)))
    .groupBy(schema.destinations.accountId);
  return new Map(rows.map((r) => [r.id!, r.n]));
}

function toAccount(row: AccountRow, box: SecretBox, used: number): Account {
  let hint = "Unreadable credential";
  const retired = row.credentialType === "retired";
  if (retired) {
    hint = "Stored before Scrape Weaver: delete it and connect again";
  } else if (row.credentialType === "removed") {
    hint = "Removed in Scrape Weaver: connect it again";
  } else {
    try {
      hint = hintFor(box.open<StoredCredential>(row.credentials));
    } catch {
      // Wrong master key or corrupted value: still list the account so it can be replaced.
    }
  }
  const linked = weaverCredentialOf(row, box);
  return {
    id: row.id,
    provider: row.provider,
    label: row.label,
    credentialType: retired
      ? "retired"
      : (row.credentialType as Exclude<Account["credentialType"], "retired">),
    connection: linked ? { id: linked.connectionId, kind: linked.kind } : null,
    hint,
    scopes: row.scopes,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    destinationCount: used,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listAccounts(
  scope: WorkspaceScope,
  box: SecretBox,
  filter: { provider?: string } = {},
): Promise<Account[]> {
  const rows = await scope.findMany(schema.accounts, {
    where: and(
      ne(schema.accounts.provider, WEAVER_GRANT_PROVIDER),
      filter.provider ? eq(schema.accounts.provider, filter.provider) : undefined,
    ),
    orderBy: [asc(schema.accounts.provider), asc(schema.accounts.label)],
  });
  const used = await usage(
    scope,
    rows.map((r) => r.id),
  );
  return rows.map((r) => toAccount(r, box, used.get(r.id) ?? 0));
}

export async function getAccount(
  scope: WorkspaceScope,
  box: SecretBox,
  id: string,
): Promise<Account> {
  const row = await scope.findById(schema.accounts, id);
  if (!notGrant(row)) throw new NotFoundError("Account not found");
  const used = await usage(scope, [id]);
  return toAccount(row, box, used.get(id) ?? 0);
}

export async function createAccount(
  scope: WorkspaceScope,
  box: SecretBox,
  input: { provider: string; label: string; credential: CredentialInput },
): Promise<Account> {
  if (input.provider === WEAVER_GRANT_PROVIDER) {
    throw new ValidationError(`"${WEAVER_GRANT_PROVIDER}" is reserved for Scrape Weaver`, [
      { field: "provider", message: "Reserved" },
    ]);
  }
  const row = await scope.insert(schema.accounts, {
    provider: input.provider,
    label: input.label,
    credentialType: input.credential.type,
    credentials: box.seal(input.credential),
  });
  return toAccount(row, box, 0);
}

export async function updateAccount(
  scope: WorkspaceScope,
  box: SecretBox,
  id: string,
  input: { label?: string; credential?: CredentialInput },
): Promise<Account> {
  const current = await scope.findById(schema.accounts, id);
  if (!notGrant(current)) throw new NotFoundError("Account not found");
  await scope.update(schema.accounts, id, {
    ...(input.label ? { label: input.label } : {}),
    ...(input.credential
      ? {
          credentialType: input.credential.type,
          credentials: box.seal(input.credential),
          scopes: [],
          expiresAt: null,
        }
      : {}),
  });
  return getAccount(scope, box, id);
}

export async function deleteAccount(
  scope: WorkspaceScope,
  id: string,
  deps: { box?: SecretBox; weaver?: WeaverServer | null } = {},
): Promise<boolean> {
  const row = await scope.findById(schema.accounts, id);
  if (!notGrant(row)) throw new NotFoundError("Account not found");
  const used = await usage(scope, [id]);
  if (used.get(id)) {
    throw new ConflictError("A destination uses this account; change or delete it first");
  }
  // Only the link goes: the connection stays in Scrape Weaver, but the workspace stops using it.
  if (deps.box) await releaseConnections(scope, deps.box, deps.weaver, [row]);
  await scope.delete(schema.accounts, id);
  return true;
}

/**
 * Gives these accounts' connections back to Weaver (`grant.release`), unless another account
 * here still uses the same connection. Skipped when the workspace isn't connected; a connection
 * Weaver already dropped (404) is fine.
 */
export async function releaseConnections(
  scope: WorkspaceScope,
  box: SecretBox,
  server: WeaverServer | null | undefined,
  rows: AccountRow[],
): Promise<void> {
  const going = new Map<string, string>();
  for (const row of rows) {
    const credential = weaverCredentialOf(row, box);
    if (credential) going.set(row.id, credential.connectionId);
  }
  if (going.size === 0) return;
  const weaver = await maybeWeaverFor(scope, server);
  if (!weaver) return;
  await releaseUnused(scope, box, weaver, [...new Set(going.values())], new Set(going.keys()));
}

/**
 * Gives these connections back to Weaver, except those an account here (other than `except`)
 * still links. Weaver's 404 or 401 means there's nothing left to give back.
 */
export async function releaseUnused(
  scope: WorkspaceScope,
  box: SecretBox,
  weaver: Weaver,
  connectionIds: string[],
  except: Set<string> = new Set(),
): Promise<void> {
  if (connectionIds.length === 0) return;
  const others = await scope.findMany(schema.accounts, {
    where: inArray(schema.accounts.credentialType, ["weaver", "removed"]),
  });
  const stillUsed = new Set(
    others.filter((r) => !except.has(r.id)).map((r) => weaverCredentialOf(r, box)?.connectionId),
  );
  for (const connectionId of connectionIds) {
    if (stillUsed.has(connectionId)) continue;
    try {
      await weaver.client.grant.release(connectionId);
    } catch (e) {
      if (e instanceof WeaverError && (e.code === "NOT_FOUND" || e.code === "UNAUTHENTICATED")) {
        continue;
      }
      throw new ConflictError(
        `Couldn't tell Scrape Weaver to stop sharing the connection: ${(e as Error).message}; try again`,
      );
    }
  }
}

/**
 * Links a Scrape Weaver connection as an account of `provider` (a connector's or website's
 * key), once the person shared it with the workspace on Weaver's page. Linking it again returns
 * the existing account, and brings a `removed` one back.
 */
export async function linkWeaverConnection(
  scope: WorkspaceScope,
  box: SecretBox,
  input: { provider: string; connection: WeaverConnection; label?: string },
): Promise<Account> {
  const { connection } = input;
  const rows = await scope.findMany(schema.accounts, {
    where: eq(schema.accounts.provider, input.provider),
  });
  const credential: WeaverCredential = {
    type: "weaver",
    connectionId: connection.id,
    kind: connection.kind,
    ...(connection.kind === "oauth" ? { appId: connection.app?.id ?? null } : {}),
  };
  const existing = rows.find((r) => weaverCredentialOf(r, box)?.connectionId === connection.id);
  if (existing) {
    const stored = weaverCredentialOf(existing, box);
    const missingApp = connection.kind === "oauth" && !stored?.appId && !!connection.app;
    if (existing.credentialType !== "weaver" || missingApp) {
      await scope.update(schema.accounts, existing.id, {
        credentialType: "weaver",
        scopes: connection.scopes,
        ...(missingApp ? { credentials: box.seal(credential) } : {}),
      });
    }
    return getAccount(scope, box, existing.id);
  }
  const row = await scope.insert(schema.accounts, {
    provider: input.provider,
    label: input.label?.trim() || connection.label,
    credentialType: "weaver",
    credentials: box.seal(credential),
    scopes: connection.scopes,
  });
  return toAccount(row, box, 0);
}

/** Weaver doesn't share the account's connection with the workspace any more (a 404). */
export async function markConnectionRemoved(scope: WorkspaceScope, accountId: string) {
  const row = await scope.findById(schema.accounts, accountId);
  if (row?.credentialType === "weaver") {
    await scope.update(schema.accounts, accountId, { credentialType: "removed" });
  }
}

/** The same, for every account here that links this connection. */
export async function markConnectionRemovedEverywhere(
  scope: WorkspaceScope,
  box: SecretBox,
  connectionId: string,
) {
  const rows = await scope.findMany(schema.accounts, {
    where: eq(schema.accounts.credentialType, "weaver"),
  });
  for (const row of rows) {
    if (weaverCredentialOf(row, box)?.connectionId === connectionId) {
      await scope.update(schema.accounts, row.id, { credentialType: "removed" });
    }
  }
}

/** The Weaver connection behind an account, for code that calls Weaver itself. */
export async function weaverConnectionOf(
  scope: WorkspaceScope,
  box: SecretBox,
  accountId: string,
): Promise<{ row: AccountRow; credential: WeaverCredential }> {
  const row = await scope.findById(schema.accounts, accountId);
  if (!notGrant(row)) throw new ValidationError("The account was deleted");
  if (row.credentialType === "retired") throw new ValidationError(RETIRED);
  if (row.credentialType === "removed") throw new ValidationError(removedMessage(row.label));
  const credential = weaverCredentialOf(row, box);
  if (!credential) throw new ValidationError(`"${row.label}" isn't a Scrape Weaver connection`);
  return { row, credential };
}

/**
 * Reads credentials for a workspace's accounts. Refuses refs for other workspaces or for an
 * account of a different provider, so a destination can't borrow another service's secret, and
 * never reads the workspace's Weaver grant.
 *
 * Weaver accounts: an OAuth account resolves to a fresh access token (Weaver refreshes it); a
 * website login resolves to a `session` credential whose requests go through Weaver's proxy,
 * only to the site's domains. Both use the workspace's grant.
 */
export class AccountCredentialResolver implements CredentialResolver {
  constructor(
    private readonly scope: WorkspaceScope,
    private readonly box: SecretBox,
    private readonly weaver?: WeaverServer | null,
  ) {}

  async resolve(ref: AccountRef): Promise<Credential> {
    if (ref.workspaceId !== this.scope.workspaceId) throw new NotFoundError("Account not found");
    const row = await this.scope.findById(schema.accounts, ref.accountId);
    if (!notGrant(row)) throw new NotFoundError("Account not found");
    if (row.provider !== ref.provider) {
      throw new ConflictError(`Account "${row.label}" is for ${row.provider}, not ${ref.provider}`);
    }
    if (row.credentialType === "retired") throw new ValidationError(RETIRED);
    if (row.credentialType === "removed") throw new ValidationError(removedMessage(row.label));
    const credential = this.box.open<StoredCredential>(row.credentials);
    if (credential.type !== "weaver") return credential;

    const weaver = await weaverFor(this.scope, this.weaver);
    const removed = async (e: unknown): Promise<never> => {
      if (e instanceof WeaverError && e.code === "NOT_FOUND") {
        await markConnectionRemoved(this.scope, row.id);
        throw new ValidationError(removedMessage(row.label));
      }
      throw e;
    };
    if (credential.kind === "oauth") {
      // Weaver's own errors go up as they are: destinations retry the ones it calls retryable.
      const token = await weaver.client.connections.token(credential.connectionId).catch(removed);
      return {
        type: "oauth2",
        accessToken: token.accessToken,
        ...(token.expiresAt ? { expiresAt: Date.parse(token.expiresAt) } : {}),
        scopes: token.scopes,
      };
    }
    // The site's domains, from its link here, so a wrong URL fails before reaching Weaver.
    const [site] = await this.scope.findMany(schema.connectors, {
      where: eq(schema.connectors.provider, row.provider),
    });
    const domains = (site?.config as { domains?: string[] } | undefined)?.domains ?? [];
    const proxied = connectionFetch(weaver.client, credential.connectionId);
    return {
      type: "session",
      connectionId: credential.connectionId,
      domains,
      fetch: (input, init) => proxied(input, init).catch(removed),
    };
  }
}
