import { type Database, schema } from "@scrapbook/db";
import { and, asc, eq } from "drizzle-orm";

import { WorkspaceScope } from "./scope";

export type Workspace = typeof schema.workspaces.$inferSelect;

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

export async function createWorkspace(
  db: Database,
  ownerId: string,
  input: { key: string; name: string; icon?: string | null; settings?: Workspace["settings"] },
): Promise<Workspace> {
  const [row] = await db
    .insert(schema.workspaces)
    .values({ ownerId, ...input, settings: input.settings ?? { aiEnabled: true } })
    .returning();
  if (!row) throw new Error("Failed to create workspace");
  return row;
}

/** Every user has at least one workspace; the first is created on demand. */
export async function ensureDefaultWorkspace(db: Database, ownerId: string): Promise<Workspace[]> {
  const existing = await listWorkspaces(db, ownerId);
  if (existing.length > 0) return existing;
  await db
    .insert(schema.workspaces)
    .values({ ownerId, ...DEFAULT_WORKSPACE, settings: { aiEnabled: true } })
    .onConflictDoNothing();
  return listWorkspaces(db, ownerId);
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
