/**
 * Connected accounts (ADR 0012, 0038): per-workspace credentials for external services,
 * encrypted at rest. The API never returns a secret; `CredentialResolver` is the only way to
 * read one.
 *
 * Website logins and OAuth accounts live in Scrape Weaver. Here they're `weaver` accounts that
 * hold only the connection's id: requests with a website login go through Weaver's proxy, and
 * an OAuth account's access token is asked for fresh on each use.
 */
import type { AccountRef, Credential, CredentialResolver } from "@scrapbook/connectors";
import type { Account, CredentialInput } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import { asc, count, eq, inArray } from "drizzle-orm";

import { ConflictError, NotFoundError, ValidationError } from "./errors";
import type { WorkspaceScope } from "./scope";
import type { SecretBox } from "./secrets";
import { type Weaver, connectionFetch, requireWeaver, viaWeaver } from "./weaver";

type AccountRow = typeof schema.accounts.$inferSelect;

/** A Scrape Weaver connection: a website login (`site`) or an OAuth account (`oauth`). */
export type WeaverCredential = {
  type: "weaver";
  connectionId: string;
  kind: "site" | "oauth";
};

/** What an account stores (sealed). */
export type StoredCredential = CredentialInput | WeaverCredential;

const RETIRED =
  "This account was stored before websites and OAuth moved to Scrape Weaver; delete it and link or connect it again";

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

function weaverCredentialOf(row: AccountRow, box: SecretBox): WeaverCredential | null {
  if (row.credentialType !== "weaver") return null;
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
    where: filter.provider ? eq(schema.accounts.provider, filter.provider) : undefined,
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
  if (!row) throw new NotFoundError("Account not found");
  const used = await usage(scope, [id]);
  return toAccount(row, box, used.get(id) ?? 0);
}

export async function createAccount(
  scope: WorkspaceScope,
  box: SecretBox,
  input: { provider: string; label: string; credential: CredentialInput },
): Promise<Account> {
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
  if (!current) throw new NotFoundError("Account not found");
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

export async function deleteAccount(scope: WorkspaceScope, id: string): Promise<boolean> {
  const row = await scope.findById(schema.accounts, id);
  if (!row) throw new NotFoundError("Account not found");
  const used = await usage(scope, [id]);
  if (used.get(id)) {
    throw new ConflictError("A destination uses this account; change or delete it first");
  }
  // Only the link goes: the connection stays in Scrape Weaver.
  await scope.delete(schema.accounts, id);
  return true;
}

/**
 * Links a Scrape Weaver connection as an account of `provider`: a login of the linked website
 * with that key, or an OAuth account of that connector's app. The connection must belong to
 * that site or app. Linking it again returns the existing account.
 */
export async function linkConnection(
  scope: WorkspaceScope,
  box: SecretBox,
  weaverConfig: Weaver | null | undefined,
  input: { provider: string; connectionId: string; label?: string },
): Promise<Account> {
  const weaver = requireWeaver(weaverConfig);
  const [connector] = await scope.findMany(schema.connectors, {
    where: eq(schema.connectors.provider, input.provider),
  });
  if (!connector)
    throw new NotFoundError(`Nothing in this workspace uses the key "${input.provider}"`);
  const connection = await viaWeaver(() => weaver.client.connections.get(input.connectionId));
  const config = connector.config as { weaverSiteId?: string; oauth?: { weaverAppId?: string } };
  if (connector.kind === "site") {
    if (connection.kind !== "site" || connection.site?.id !== config.weaverSiteId) {
      throw new ValidationError(`"${connection.label}" isn't a login for ${connector.name}`);
    }
  } else if (connection.kind !== "oauth" || connection.app?.id !== config.oauth?.weaverAppId) {
    throw new ValidationError(
      `"${connection.label}" isn't an account of ${connector.name}'s OAuth app`,
    );
  }

  const rows = await scope.findMany(schema.accounts, {
    where: eq(schema.accounts.provider, input.provider),
  });
  const existing = rows.find((r) => weaverCredentialOf(r, box)?.connectionId === connection.id);
  if (existing) return getAccount(scope, box, existing.id);

  const credential: WeaverCredential = {
    type: "weaver",
    connectionId: connection.id,
    kind: connection.kind,
  };
  const row = await scope.insert(schema.accounts, {
    provider: input.provider,
    label: input.label?.trim() || connection.label,
    credentialType: "weaver",
    credentials: box.seal(credential),
    scopes: connection.scopes,
  });
  return toAccount(row, box, 0);
}

/** The Weaver connection behind an account, for code that calls Weaver itself. */
export async function weaverConnectionOf(
  scope: WorkspaceScope,
  box: SecretBox,
  accountId: string,
): Promise<{ row: AccountRow; credential: WeaverCredential }> {
  const row = await scope.findById(schema.accounts, accountId);
  if (!row) throw new ValidationError("The account was deleted");
  if (row.credentialType === "retired") throw new ValidationError(RETIRED);
  const credential = weaverCredentialOf(row, box);
  if (!credential) throw new ValidationError(`"${row.label}" isn't a Scrape Weaver connection`);
  return { row, credential };
}

/**
 * Reads credentials for a workspace's accounts. Refuses refs for other workspaces or for an
 * account of a different provider, so a destination can't borrow another service's secret.
 *
 * Weaver accounts: an OAuth account resolves to a fresh access token (Weaver refreshes it); a
 * website login resolves to a `session` credential whose requests go through Weaver's proxy,
 * only to the site's domains.
 */
export class AccountCredentialResolver implements CredentialResolver {
  constructor(
    private readonly scope: WorkspaceScope,
    private readonly box: SecretBox,
    private readonly weaver?: Weaver | null,
  ) {}

  async resolve(ref: AccountRef): Promise<Credential> {
    if (ref.workspaceId !== this.scope.workspaceId) throw new NotFoundError("Account not found");
    const row = await this.scope.findById(schema.accounts, ref.accountId);
    if (!row) throw new NotFoundError("Account not found");
    if (row.provider !== ref.provider) {
      throw new ConflictError(`Account "${row.label}" is for ${row.provider}, not ${ref.provider}`);
    }
    if (row.credentialType === "retired") throw new ValidationError(RETIRED);
    const credential = this.box.open<StoredCredential>(row.credentials);
    if (credential.type !== "weaver") return credential;

    const weaver = requireWeaver(this.weaver);
    if (credential.kind === "oauth") {
      // Weaver's own errors go up as they are: destinations retry the ones it calls retryable.
      const token = await weaver.client.connections.token(credential.connectionId);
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
    return {
      type: "session",
      connectionId: credential.connectionId,
      domains,
      fetch: connectionFetch(weaver.client, credential.connectionId),
    };
  }
}
