/**
 * The data-access layer's single entry point for kernel rows (ADR 0007).
 *
 * Every read and write of a workspace-owned table goes through a `WorkspaceScope`, which
 * pins `workspace_id` on inserts and adds it to every WHERE clause. Code outside this
 * package should never query kernel tables directly.
 */
import type { Database } from "@scrapbook/db";
import { type InferInsertModel, type InferSelectModel, type SQL, and, eq } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";

/** Any kernel table that has `id` and `workspace_id` columns. */
export type ScopedTable = PgTable & { id: AnyPgColumn; workspaceId: AnyPgColumn };

type Row<T extends ScopedTable> = InferSelectModel<T>;
type NewRow<T extends ScopedTable> = Omit<InferInsertModel<T>, "workspaceId" | "id"> & {
  id?: string;
};
type Patch<T extends ScopedTable> = Partial<Omit<InferInsertModel<T>, "workspaceId" | "id">>;

export type FindManyOptions = {
  where?: SQL;
  orderBy?: SQL | AnyPgColumn | (SQL | AnyPgColumn)[];
  limit?: number;
  offset?: number;
};

export class WorkspaceScope {
  constructor(
    readonly db: Database,
    readonly workspaceId: string,
  ) {
    if (!workspaceId) throw new Error("WorkspaceScope requires a workspace id");
  }

  /** Runs `fn` in a transaction with a scope bound to it. */
  async transaction<T>(fn: (scope: WorkspaceScope) => Promise<T>): Promise<T> {
    return this.db.transaction((tx) =>
      fn(new WorkspaceScope(tx as unknown as Database, this.workspaceId)),
    );
  }

  /** `workspace_id = $ws AND ...conditions`. Use it for any hand-written query. */
  where(table: ScopedTable, ...conditions: (SQL | undefined)[]): SQL {
    return and(eq(table.workspaceId, this.workspaceId), ...conditions) as SQL;
  }

  async findMany<T extends ScopedTable>(table: T, opts: FindManyOptions = {}): Promise<Row<T>[]> {
    // Drizzle's builder types don't survive generic tables; the casts stay local to this class.
    let q = (this.db as any).select().from(table).where(this.where(table, opts.where));
    if (opts.orderBy) q = q.orderBy(...[opts.orderBy].flat());
    if (opts.limit !== undefined) q = q.limit(opts.limit);
    if (opts.offset !== undefined) q = q.offset(opts.offset);
    return q;
  }

  async findById<T extends ScopedTable>(table: T, id: string): Promise<Row<T> | null> {
    const rows = await this.findMany(table, { where: eq(table.id, id), limit: 1 });
    return rows[0] ?? null;
  }

  async insert<T extends ScopedTable>(table: T, values: NewRow<T>): Promise<Row<T>> {
    const [row] = await (this.db as any)
      .insert(table)
      .values({ ...values, workspaceId: this.workspaceId })
      .returning();
    return row;
  }

  async insertMany<T extends ScopedTable>(table: T, values: NewRow<T>[]): Promise<Row<T>[]> {
    if (values.length === 0) return [];
    return (this.db as any)
      .insert(table)
      .values(values.map((v) => ({ ...v, workspaceId: this.workspaceId })))
      .returning();
  }

  /** Returns the updated row, or null if it doesn't exist in this workspace. */
  async update<T extends ScopedTable>(
    table: T,
    id: string,
    patch: Patch<T>,
  ): Promise<Row<T> | null> {
    const { workspaceId: _ws, id: _id, ...safe } = patch as Record<string, unknown>;
    const [row] = await (this.db as any)
      .update(table)
      .set(safe)
      .where(this.where(table, eq(table.id, id)))
      .returning();
    return row ?? null;
  }

  /** Returns true if a row was deleted. */
  async delete<T extends ScopedTable>(table: T, id: string): Promise<boolean> {
    const rows = await (this.db as any)
      .delete(table)
      .where(this.where(table, eq(table.id, id)))
      .returning({ id: table.id });
    return rows.length > 0;
  }
}
