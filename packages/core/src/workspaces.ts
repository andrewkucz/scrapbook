import { type Database, schema } from "@scrapbook/db";
import { quoteIdent, toKey, workspaceSchemaName } from "@scrapbook/fields";
import { and, asc, eq, like, or, sql } from "drizzle-orm";

import { ConflictError, NotFoundError } from "./errors";
import { dropOrphanFieldIndexes } from "./field-indexes";
import { WorkspaceScope } from "./scope";
import { seedTraits } from "./traits";

export type Workspace = typeof schema.workspaces.$inferSelect;
export type WorkspaceSettings = Workspace["settings"];

export const DEFAULT_WORKSPACE = { key: "personal", name: "Personal" } as const;

/**
 * Workspaces are the one kernel table scoped by owner rather than by workspace.
 * These helpers are the only place it is queried.
 */
export async function listWorkspaces(db: Database, ownerId: string): Promise<Workspace[]> {
  return db
    .select()
    .from(schema.workspaces)
    .where(eq(schema.workspaces.ownerId, ownerId))
    .orderBy(asc(schema.workspaces.position), asc(schema.workspaces.createdAt));
}

export async function getWorkspace(
  db: Database,
  ownerId: string,
  workspaceId: string,
): Promise<Workspace | null> {
  const [row] = await db
    .select()
    .from(schema.workspaces)
    .where(and(eq(schema.workspaces.ownerId, ownerId), eq(schema.workspaces.id, workspaceId)))
    .limit(1);
  return row ?? null;
}

/**
 * SQL schema for the workspace's generated views, plus seed traits (once: a deleted seed
 * trait stays deleted). Idempotent.
 */
async function setUpWorkspace(db: Database, workspace: Workspace) {
  await db.execute(
    sql.raw(`create schema if not exists ${quoteIdent(workspaceSchemaName(workspace.key))}`),
  );
  if (workspace.settings.seeded) return;
  await seedTraits(new WorkspaceScope(db, workspace.id));
  await db
    .update(schema.workspaces)
    .set({ settings: { ...workspace.settings, seeded: true } })
    .where(eq(schema.workspaces.id, workspace.id));
}

/** Boot step: brings every workspace up to date (view schemas, first-time seeds). */
export async function setUpAllWorkspaces(db: Database) {
  const all = await db.select().from(schema.workspaces);
  for (const w of all) await setUpWorkspace(db, w);
  await dropOrphanFieldIndexes(db);
  await dropOrphanWorkspaceSchemas(db, new Set(all.map((w) => workspaceSchemaName(w.key))));
}

/**
 * Drops `ws_*` schemas no workspace owns (left behind when a user and their workspaces are
 * deleted by cascade). Only schemas holding nothing but views are touched, so hand-made
 * tables are never lost.
 */
export async function dropOrphanWorkspaceSchemas(
  db: Database,
  owned?: Set<string>,
): Promise<string[]> {
  const keep =
    owned ??
    new Set(
      (await db.select({ key: schema.workspaces.key }).from(schema.workspaces)).map((w) =>
        workspaceSchemaName(w.key),
      ),
    );
  const result = await db.execute<{ name: string; others: number }>(sql`
    select n.nspname as name,
           count(c.oid) filter (where c.relkind <> 'v')::int as others
    from pg_namespace n
    left join pg_class c on c.relnamespace = n.oid
    where n.nspname like 'ws\_%'
    group by n.nspname`);
  const dropped: string[] = [];
  for (const row of result.rows) {
    if (keep.has(row.name) || row.others > 0) continue;
    await db.execute(sql.raw(`drop schema ${quoteIdent(row.name)} cascade`));
    dropped.push(row.name);
  }
  return dropped;
}

/**
 * Workspace keys are unique across all users because each names a Postgres schema
 * (`ws_<key>`). A derived key that's taken gets a numeric suffix.
 */
async function freeKey(db: Database, base: string): Promise<string> {
  const rows = await db
    .select({ key: schema.workspaces.key })
    .from(schema.workspaces)
    .where(or(eq(schema.workspaces.key, base), like(schema.workspaces.key, `${base}\\_%`)));
  const taken = new Set(rows.map((r) => r.key));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `_${n}`;
    const key = base.slice(0, 40 - suffix.length) + suffix;
    if (!taken.has(key)) return key;
  }
}

export async function createWorkspace(
  db: Database,
  ownerId: string,
  input: { key?: string; name: string; icon?: string | null; settings?: WorkspaceSettings },
): Promise<Workspace> {
  const existing = await listWorkspaces(db, ownerId);
  let key: string;
  if (input.key) {
    key = input.key;
    const [clash] = await db
      .select({ id: schema.workspaces.id })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.key, key));
    if (clash) throw new ConflictError(`A workspace with key "${key}" already exists`);
  } else {
    key = await freeKey(db, toKey(input.name, "workspace"));
  }
  const [row] = await db
    .insert(schema.workspaces)
    .values({
      ownerId,
      key,
      name: input.name,
      icon: input.icon ?? null,
      position: existing.length,
      settings: { aiEnabled: true, ...input.settings },
    })
    .returning();
  if (!row) throw new Error("Failed to create workspace");
  await setUpWorkspace(db, row);
  return row;
}

export async function updateWorkspace(
  db: Database,
  ownerId: string,
  id: string,
  patch: { name?: string; icon?: string | null; settings?: WorkspaceSettings },
): Promise<Workspace> {
  const current = await getWorkspace(db, ownerId, id);
  if (!current) throw new NotFoundError("Workspace not found");
  const [row] = await db
    .update(schema.workspaces)
    .set({
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
      ...(patch.settings ? { settings: { ...current.settings, ...patch.settings } } : {}),
    })
    .where(and(eq(schema.workspaces.ownerId, ownerId), eq(schema.workspaces.id, id)))
    .returning();
  return row!;
}

/** Every user has at least one workspace; the first is created on demand. */
export async function ensureDefaultWorkspace(db: Database, ownerId: string): Promise<Workspace[]> {
  const existing = await listWorkspaces(db, ownerId);
  if (existing.length > 0) return existing;
  // Concurrent first requests may race. A lost race inserts nothing: either this user's other
  // request created the workspace (returned below), or another user took the key (try again).
  for (let attempt = 0; attempt < 3; attempt++) {
    const key = await freeKey(db, DEFAULT_WORKSPACE.key);
    const [row] = await db
      .insert(schema.workspaces)
      .values({ ownerId, key, name: DEFAULT_WORKSPACE.name, settings: { aiEnabled: true } })
      .onConflictDoNothing()
      .returning();
    if (row) await setUpWorkspace(db, row);
    const all = await listWorkspaces(db, ownerId);
    if (all.length > 0) return all;
  }
  throw new Error("Couldn't create a default workspace");
}

/**
 * Resolves the workspace a request acts in: the requested id if the user owns it,
 * otherwise the user's first workspace. Returns null for an unknown requested id.
 */
export async function resolveWorkspace(
  db: Database,
  ownerId: string,
  requestedId?: string | null,
): Promise<{ workspace: Workspace; scope: WorkspaceScope } | null> {
  const all = await ensureDefaultWorkspace(db, ownerId);
  const workspace = requestedId ? all.find((w) => w.id === requestedId) : all[0];
  if (!workspace) return null;
  return { workspace, scope: new WorkspaceScope(db, workspace.id) };
}
