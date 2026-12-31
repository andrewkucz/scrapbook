/** On-demand field indexes against Postgres (ADR 0042). */
import { schema } from "@scrapbook/db";
import { createTestDb } from "@scrapbook/db/testing";
import type { FieldDef, FieldListInput, Filter } from "@scrapbook/fields";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { dropOrphanFieldIndexes, fieldIndexStatements } from "./field-indexes";
import { filterConditions } from "./filters";
import { createRecord, listRecords } from "./records";
import { WorkspaceScope } from "./scope";
import { createTestUser } from "./test-helpers";
import { createType, deleteType, updateType } from "./types";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

const choices = [{ key: "done", label: "Done" }];
const FIELDS = [
  { key: "name", name: "Name", kind: "text", options: {}, indexed: true },
  { key: "size", name: "Size", kind: "number", options: {}, indexed: true },
  { key: "takes", name: "Takes", kind: "duration", options: {}, indexed: true },
  { key: "due", name: "Due", kind: "date", options: {}, indexed: true },
  { key: "starts", name: "Starts", kind: "datetime", options: {}, indexed: true },
  { key: "state", name: "State", kind: "status", options: { choices }, indexed: true },
  { key: "place", name: "Place", kind: "geo", options: {}, indexed: true },
  { key: "plain", name: "Plain", kind: "number", options: {} },
] as FieldListInput;

describe("field indexes", () => {
  let scope: WorkspaceScope;
  let workspace: Awaited<ReturnType<typeof createWorkspace>>;
  let typeId: string;
  let fields: FieldDef[];

  beforeAll(async () => {
    const user = await createTestUser(db);
    workspace = await createWorkspace(db, user.id, { key: "field_indexes", name: "Indexes" });
    scope = new WorkspaceScope(db, workspace.id);
    const type = await createType(scope, workspace, { name: "Things", fields: FIELDS });
    typeId = type.id;
    fields = type.fields;
  });

  const names = async (id = typeId) => {
    const { rows } = await db.execute<{ name: string }>(
      sql`select indexname as name from pg_indexes where indexname like ${`sbf\\_${id.replaceAll("-", "")}%`}`,
    );
    return rows.map((r) => r.name).sort((a, b) => a.localeCompare(b));
  };

  /** The plan for a filter, with full scans discouraged so an index is used if it can be. */
  const plan = (filter: Filter) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`set local enable_seqscan = off`);
      const r = schema.records;
      const where = scope.where(
        r,
        eq(r.typeId, typeId),
        sql`${r.deletedAt} is null`,
        ...filterConditions(scope, [filter], fields),
      );
      const { rows } = await tx.execute<Record<string, string>>(
        sql`explain ${tx.select().from(r).where(where).getSQL()}`,
      );
      return rows.map((x) => x["QUERY PLAN"]).join("\n");
    });

  it("makes one per marked field that can have one", async () => {
    // Everything but `name` (text has none) and `plain` (not marked).
    expect(await names()).toEqual([...fieldIndexStatements(typeId, fields).keys()].sort());
    expect(await names()).toHaveLength(6);
  });

  it("answers filters from the index", async () => {
    const used = async (field: string, op: Filter["op"], value: Filter["value"]) => {
      const name = [
        ...fieldIndexStatements(
          typeId,
          fields.filter((f) => f.key === field),
        ).keys(),
      ][0];
      expect(await plan({ field, op, value }), field).toContain(name);
    };
    await used("size", "gt", 5);
    await used("takes", "lte", "1h");
    await used("due", "lt", "today");
    await used("starts", "eq", "2026-07-01");
    await used("state", "in", ["done"]);
    await used("place", "near", { lat: 0, lng: 179.9, km: 50 });
  });

  it("still saves values the kind can't read, whatever their size", async () => {
    const bad = {
      name: "bad",
      size: "lots",
      due: "today",
      starts: "soon",
      state: "x".repeat(20_000),
      place: { lat: "north", lng: 3 },
    };
    const record = await createRecord(scope, { typeId, data: bad });
    expect(record.valid).toBe(false);
    const due = await listRecords(scope, {
      typeId,
      filters: [{ field: "due", op: "gte", value: "2000-01-01" }],
    });
    expect(due.total).toBe(0);
  });

  it("follows key and flag changes, and goes with the type", async () => {
    const before = await names();
    const next = fields.map((f) =>
      f.key === "size" ? { ...f, key: "weight" } : f.key === "due" ? { ...f, indexed: false } : f,
    ) as FieldDef[];
    await updateType(scope, workspace, { id: typeId, name: "Things", fields: next });
    const after = await names();
    expect(after).toEqual([...fieldIndexStatements(typeId, next).keys()].sort());
    expect(after.filter((n) => !before.includes(n))).toHaveLength(1);

    const gone = await createType(scope, workspace, { name: "Gone", fields: FIELDS });
    expect(await names(gone.id)).toHaveLength(6);
    await deleteType(scope, workspace, gone.id);
    expect(await names(gone.id)).toEqual([]);
  });

  it("cleans up after a workspace deleted by cascade", async () => {
    const user = await createTestUser(db);
    const doomed = await createWorkspace(db, user.id, { key: "field_indexes_2", name: "Doomed" });
    const type = await createType(new WorkspaceScope(db, doomed.id), doomed, {
      name: "Things",
      fields: FIELDS,
    });
    await db.delete(schema.workspaces).where(eq(schema.workspaces.id, doomed.id));
    expect(await dropOrphanFieldIndexes(db)).toHaveLength(6);
    expect(await names(type.id)).toEqual([]);
    expect((await names()).length).toBeGreaterThan(0);
  });
});
