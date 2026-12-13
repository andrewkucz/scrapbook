/**
 * Connected accounts (ADR 0012): per-workspace credentials for external services, encrypted
 * at rest. The API never returns a secret; `CredentialResolver` is the only way to read one.
 */
import type { AccountRef, Credential, CredentialResolver } from "@scrapbook/connectors";
import type { Account, CredentialInput } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import { asc, count, eq, inArray } from "drizzle-orm";

import { ConflictError, NotFoundError } from "./errors";
import type { WorkspaceScope } from "./scope";
import type { SecretBox } from "./secrets";

type AccountRow = typeof schema.accounts.$inferSelect;

/** Stored credential: the `Credential` an action receives, plus OAuth bookkeeping. */
export type StoredCredential = Credential & { refreshToken?: string; tokenUrl?: string };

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
    case "oauth2":
      return `OAuth (${credential.scopes.join(" ") || "no scopes"})`;
    case "hmac":
      return `Signing secret ${mask(credential.secret)}`;
    case "none":
      return "No credential";
  }
}

function toCredential(input: CredentialInput): StoredCredential {
  return input;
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
  try {
    hint = hintFor(box.open<StoredCredential>(row.credentials));
  } catch {
    // Wrong master key or corrupted value: still list the account so it can be replaced.
  }
  return {
    id: row.id,
    provider: row.provider,
    label: row.label,
    credentialType: row.credentialType as Account["credentialType"],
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
  const credential = toCredential(input.credential);
  const row = await scope.insert(schema.accounts, {
    provider: input.provider,
    label: input.label,
    credentialType: credential.type,
    credentials: box.seal(credential),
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
  const credential = input.credential ? toCredential(input.credential) : undefined;
  await scope.update(schema.accounts, id, {
    ...(input.label ? { label: input.label } : {}),
    ...(credential
      ? { credentialType: credential.type, credentials: box.seal(credential), expiresAt: null }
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
  await scope.delete(schema.accounts, id);
  return true;
}

/**
 * Reads credentials for a workspace's accounts. Refuses refs for other workspaces or for an
 * account of a different provider, so a destination can't borrow another service's secret.
 */
export class AccountCredentialResolver implements CredentialResolver {
  constructor(
    private readonly scope: WorkspaceScope,
    private readonly box: SecretBox,
    private readonly refresh?: (
      row: AccountRow,
      credential: StoredCredential,
    ) => Promise<StoredCredential>,
  ) {}

  async resolve(ref: AccountRef): Promise<Credential> {
    if (ref.workspaceId !== this.scope.workspaceId) throw new NotFoundError("Account not found");
    const row = await this.scope.findById(schema.accounts, ref.accountId);
    if (!row) throw new NotFoundError("Account not found");
    if (row.provider !== ref.provider) {
      throw new ConflictError(`Account "${row.label}" is for ${row.provider}, not ${ref.provider}`);
    }
    let credential = this.box.open<StoredCredential>(row.credentials);
    if (credential.type === "oauth2" && this.refresh) {
      credential = await this.refresh(row, credential);
    }
    const { refreshToken: _r, tokenUrl: _t, ...rest } = credential;
    return rest as Credential;
  }
}
