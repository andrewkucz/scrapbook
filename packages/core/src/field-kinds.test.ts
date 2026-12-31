/** Field kinds against Postgres (ADR 0040): lenient saves, sorting, and typed SQL view columns. */
import { createTestDb } from "@scrapbook/db/testing";
import type { FieldListInput } from "@scrapbook/fields";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { createRecord, listRecords } from "./records";
import { WorkspaceScope } from "./scope";
import { createTestUser } from "./test-helpers";
import { createType } from "./types";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

const FIELDS = [
  { key: "name", name: "Name", kind: "text", options: {} },
  { key: "price", name: "Price", kind: "money", options: { currency: "EUR" } },
  { key: "starts", name: "Starts", kind: "datetime", options: { timeZone: "America/New_York" } },
  { key: "takes", name: "Takes", kind: "duration", options: { unit: "minutes" } },
] as FieldListInput;

describe("field kinds in Postgres", () => {
  let scope: WorkspaceScope;
  let typeId: string;

  beforeAll(async () => {
    const user = await createTestUser(db);
    const workspace = await createWorkspace(db, user.id, { key: "field_kinds", name: "Kinds" });
    scope = new WorkspaceScope(db, workspace.id);
    typeId = (await createType(scope, workspace, { name: "Things", fields: FIELDS })).id;
    const add = (data: Record<string, unknown>) => createRecord(scope, { typeId, data });
    await add({ name: "a", price: "€1,234.50", starts: "2026-07-01 18:30", takes: "1h 30m" });
    await add({ name: "b", price: 9, starts: "2026-07-01T20:00:00Z", takes: 45 });
    await add({ name: "bad", price: "£5", starts: "whenever", takes: "ages" });
  });

  const view = async (select: string, name: string) => {
    const { rows } = await db.execute<Record<string, unknown>>(
      sql.raw(`select ${select} from ws_field_kinds.things where name = '${name}'`),
    );
    return rows[0];
  };

  it("saves values it can't read, flagged", async () => {
    const { items } = await listRecords(scope, { typeId, needsFixing: true });
    expect(items.map((r) => r.data)).toEqual([
      { name: "bad", price: "£5", starts: "whenever", takes: "ages" },
    ]);
    expect(new Set(items[0]!.issues.map((i) => i.field))).toEqual(
      new Set(["price", "starts", "takes"]),
    );
  });

  it("sorts by value", async () => {
    const names = async (sort: string) =>
      (await listRecords(scope, { typeId, sort, dir: "asc" })).items
        .map((r) => r.title)
        .filter((t) => t !== "bad");
    expect(await names("price")).toEqual(["b", "a"]);
    expect(await names("takes")).toEqual(["b", "a"]);
    expect(await names("starts")).toEqual(["b", "a"]);
  });

  it("gives typed view columns, and null for values that don't cast", async () => {
    expect(
      await view(
        `price::float as price, pg_typeof(starts)::text as t,
         starts = '2026-07-01T22:30:00Z'::timestamptz as same,
         takes = interval '90 minutes' as took`,
        "a",
      ),
    ).toEqual({ price: 1234.5, t: "timestamp with time zone", same: true, took: true });
    expect(await view("price, starts, takes", "bad")).toEqual({
      price: null,
      starts: null,
      takes: null,
    });
  });
});
