/**
 * Phase 6: saved views bound to fields by kind, the geo and rank field kinds, and ranking
 * records by dragging.
 */
import { schema } from "@scrapbook/db";
import { createTestDb } from "@scrapbook/db/testing";
import type { FieldDef } from "@scrapbook/fields";
import { defaultViewConfig, viewKindsFor } from "@scrapbook/fields/views";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { createRecord, getRecord, listRecords } from "./records";
import { WorkspaceScope } from "./scope";
import { createTestUser } from "./test-helpers";
import { createType, updateType } from "./types";
import {
  createView,
  deleteView,
  listViews,
  mergeRankedOrder,
  rankRecords,
  reorderViews,
  updateView,
} from "./views";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

describe("views", () => {
  let scope: WorkspaceScope;
  let other: WorkspaceScope;
  let typeId: string;
  let fields: FieldDef[];
  let workspace: Awaited<ReturnType<typeof createWorkspace>>;

  beforeAll(async () => {
    const user = await createTestUser(db);
    workspace = await createWorkspace(db, user.id, { key: "views_main", name: "Views" });
    scope = new WorkspaceScope(db, workspace.id);
    const ws2 = await createWorkspace(db, user.id, { key: "views_other", name: "Other" });
    other = new WorkspaceScope(db, ws2.id);
    const type = await createType(scope, workspace, {
      name: "Places",
      fields: [
        { key: "name", name: "Name", kind: "text", options: {} },
        {
          key: "stage",
          name: "Stage",
          kind: "status",
          options: {
            choices: [
              { key: "want", label: "Want" },
              { key: "been", label: "Been" },
            ],
          },
        },
        { key: "visited", name: "Visited", kind: "date", options: {} },
        { key: "where", name: "Where", kind: "geo", options: {} },
        { key: "rank", name: "Rank", kind: "rank", options: {} },
        { key: "photo", name: "Photo", kind: "image", options: {} },
      ],
    });
    typeId = type.id;
    fields = type.fields;
  });

  it("offers the view kinds the fields support, with bindings filled in", () => {
    expect(viewKindsFor(fields)).toEqual([
      "table",
      "list",
      "gallery",
      "board",
      "calendar",
      "map",
      "ranked",
    ]);
    expect(viewKindsFor(fields.filter((f) => f.kind === "text"))).toEqual([
      "table",
      "list",
      "gallery",
    ]);
    const id = (key: string) => fields.find((f) => f.key === key)!.id;
    expect(defaultViewConfig("board", fields)).toEqual({ groupBy: id("stage") });
    expect(defaultViewConfig("ranked", fields)).toEqual({
      rank: id("rank"),
      sort: { field: id("rank"), dir: "asc" },
    });
  });

  it("stores geo values from text and objects, and projects them into the SQL view", async () => {
    const a = await createRecord(scope, {
      typeId,
      data: { name: "Pin A", where: "https://maps.example/place/@51.5074,-0.1278,15z" },
    });
    expect(a.data.where).toEqual({ lat: 51.5074, lng: -0.1278 });
    expect(a.valid).toBe(true);
    const b = await createRecord(scope, {
      typeId,
      data: { name: "Pin B", where: { latitude: "40.7", longitude: -74, label: "Somewhere" } },
    });
    expect(b.data.where).toEqual({ lat: 40.7, lng: -74, label: "Somewhere" });
    const bad = await createRecord(scope, { typeId, data: { name: "Pin C", where: "nowhere" } });
    expect(bad.valid).toBe(false);

    const rows = await db.execute<{ where: { lat: number } | null }>(
      sql.raw(`select "where" from ws_views_main.places where _id = '${b.id}'`),
    );
    expect(rows.rows[0]?.where).toEqual({ lat: 40.7, lng: -74, label: "Somewhere" });
  });

  it("checks bindings on save and reports them after field changes", async () => {
    const id = (key: string) => fields.find((f) => f.key === key)!.id;
    await expect(
      createView(scope, { typeId, name: "Bad", kind: "map", config: {} }),
    ).rejects.toThrow(/Location/);
    await expect(
      createView(scope, { typeId, name: "Bad", kind: "board", config: { groupBy: id("name") } }),
    ).rejects.toThrow(/can't be used/);

    const board = await createView(scope, {
      typeId,
      name: "Pipeline",
      kind: "board",
      config: { groupBy: id("stage") },
    });
    const map = await createView(scope, {
      typeId,
      name: "Map",
      kind: "map",
      config: defaultViewConfig("map", fields),
    });
    expect(board.position).toBe(0);
    expect(map.position).toBe(1);
    expect(map.issues).toEqual([]);

    const renamed = await updateView(scope, board.id, {
      name: "Stages",
      kind: "board",
      config: { groupBy: id("stage"), hideEmptyGroups: true },
    });
    expect(renamed.name).toBe("Stages");

    const reordered = await reorderViews(scope, typeId, [map.id, board.id]);
    expect(reordered.map((v) => v.name)).toEqual(["Map", "Stages"]);

    // Other workspaces see none of it.
    await expect(listViews(other, typeId)).rejects.toThrow(/not found/i);
    await expect(deleteView(other, board.id)).rejects.toThrow(/not found/i);

    // Dropping the geo field leaves the map view with an issue, not an error.
    await updateType(scope, workspace, {
      id: typeId,
      name: "Places",
      fields: fields.filter((f) => f.key !== "where"),
    });
    const after = await listViews(scope, typeId);
    expect(after.find((v) => v.id === map.id)?.issues).toEqual([
      'The "Location" field no longer exists',
    ]);
    expect(after.find((v) => v.id === board.id)?.issues).toEqual([]);
  });

  it("ranks records 1…n and only writes the ones that moved", async () => {
    const [x, y, z] = await Promise.all(
      ["X", "Y", "Z"].map((name) => createRecord(scope, { typeId, data: { name } })),
    );
    const first = await rankRecords(scope, { typeId, field: "rank", ids: [x!.id, y!.id, z!.id] });
    expect(first).toHaveLength(3);
    const second = await rankRecords(scope, { typeId, field: "rank", ids: [z!.id, y!.id, x!.id] });
    // Y keeps rank 2.
    expect(second.map((c) => c.after.data.name)).toEqual(["Z", "X"]);
    expect((await getRecord(scope, y!.id)).data.rank).toBe(2);

    const listed = await listRecords(scope, { typeId, sort: "rank", dir: "asc" });
    expect(listed.items.slice(0, 3).map((r) => r.data.name)).toEqual(["Z", "Y", "X"]);

    // A filtered view shows only X and Y: swapping them leaves Z first, with no shared ranks.
    await rankRecords(scope, { typeId, field: "rank", ids: [x!.id, y!.id] });
    const after = await listRecords(scope, {
      typeId,
      sort: "rank",
      dir: "asc",
      filters: [{ field: "rank", op: "notEmpty" }],
    });
    expect(after.items.map((r) => [r.data.name, r.data.rank])).toEqual([
      ["Z", 1],
      ["X", 2],
      ["Y", 3],
    ]);

    await expect(rankRecords(scope, { typeId, field: "name", ids: [x!.id] })).rejects.toThrow(
      /not a rank field/,
    );
    await expect(rankRecords(other, { typeId, field: "rank", ids: [x!.id] })).rejects.toThrow(
      /not found/i,
    );
    const stray = await db
      .select({ id: schema.records.id })
      .from(schema.records)
      .where(sql`${schema.records.typeId} is null`)
      .limit(1);
    if (stray[0]) {
      await expect(
        rankRecords(scope, { typeId, field: "rank", ids: [stray[0].id] }),
      ).rejects.toThrow(/aren't of this type/);
    }
  });

  it("checks a view's filters, and reports ones a field change broke", async () => {
    const stage = fields.find((f) => f.key === "stage")!;
    const save = (value: string[]) =>
      createView(scope, {
        typeId,
        kind: "list",
        name: "Been",
        config: { filters: [{ field: stage.id, op: "in", value }] },
      });
    await expect(save(["nope"])).rejects.toThrow(/not one of the choices/);
    const view = await save(["been"]);
    expect(view.issues).toEqual([]);

    const without = fields.filter((f) => f.id !== stage.id);
    await updateType(scope, workspace, { id: typeId, name: "Places", fields: without });
    const broken = (await listViews(scope, typeId)).find((v) => v.id === view.id)!;
    expect(broken.issues).toEqual(["A filter's field no longer exists"]);
    await updateType(scope, workspace, { id: typeId, name: "Places", fields });
    await deleteView(scope, view.id);
  });
});

describe("mergeRankedOrder", () => {
  it("keeps unseen records after the same number of seen ones", () => {
    const merge = (current: string, ids: string) =>
      mergeRankedOrder(current.split(""), ids.split("")).join("");
    expect(merge("abc", "cba")).toBe("cba");
    expect(merge("1a2b3", "ba")).toBe("1b2a3");
    // `n` is newly ranked, behind `a`.
    expect(merge("a1b2", "anb")).toBe("a1nb2");
    expect(merge("12", "n")).toBe("12n");
    expect(merge("", "ab")).toBe("ab");
  });
});
