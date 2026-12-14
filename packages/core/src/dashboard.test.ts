/**
 * Phase 10: dashboard tiles (query + template, rendered on read) and trait update diffs.
 */
import { schema } from "@scrapbook/db";
import { createTestDb } from "@scrapbook/db/testing";
import type { FieldDef } from "@scrapbook/fields";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import {
  createTile,
  deleteTile,
  listTiles,
  previewTile,
  renderDashboard,
  reorderTiles,
  todayIn,
  updateTile,
} from "./dashboard";
import { ConflictError, ValidationError } from "./errors";
import { createRecord, listRecords } from "./records";
import { WorkspaceScope } from "./scope";
import { createTestUser } from "./test-helpers";
import { applyTraitDiff, outdatedTraits, traitDiff } from "./trait-diffs";
import { createTrait, updateTrait } from "./traits";
import { createType, getType, updateType } from "./types";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

const NOW = new Date("2026-03-10T23:30:00Z");

describe("dashboard tiles", () => {
  let scope: WorkspaceScope;
  let other: WorkspaceScope;
  let typeId: string;

  beforeAll(async () => {
    const user = await createTestUser(db);
    const ws = await createWorkspace(db, user.id, { key: "dash_main", name: "Dash" });
    scope = new WorkspaceScope(db, ws.id);
    const ws2 = await createWorkspace(db, user.id, { key: "dash_other", name: "Other" });
    other = new WorkspaceScope(db, ws2.id);
    const type = await createType(scope, ws, {
      name: "Bills",
      fields: [
        { key: "name", name: "Name", kind: "text", options: {} },
        { key: "due", name: "Due", kind: "date", options: {} },
        { key: "amount", name: "Amount", kind: "number", options: {} },
        {
          key: "state",
          name: "State",
          kind: "status",
          options: {
            choices: [
              { key: "open", label: "Open" },
              { key: "paid", label: "Paid" },
            ],
          },
        },
      ],
    });
    typeId = type.id;
    for (const [name, due, amount, state] of [
      ["Power", "2026-03-09", 80, "open"],
      ["Water", "2026-03-10", 30, "open"],
      ["Phone", "2026-03-11", 45, "open"],
      ["Rent", "2026-03-01", 1200, "paid"],
    ] as const) {
      await createRecord(scope, { typeId, data: { name, due, amount, state } });
    }
  });

  it("works out today in a time zone", () => {
    expect(todayIn(NOW)).toBe("2026-03-10");
    expect(todayIn(NOW, "Pacific/Auckland")).toBe("2026-03-11");
    expect(todayIn(NOW, "Not/AZone")).toBe("2026-03-10");
  });

  it("renders records, counts and templates against today", async () => {
    const due = await createTile(scope, {
      name: "Due",
      kind: "records",
      config: {
        typeId,
        filter: `record.data.state != "paid" and record.data.due <= today`,
        sort: { field: "due", dir: "asc" },
        template: `"$" & record.data.amount & " · " & record.data.due`,
      },
    });
    expect(due.config.limit).toBe(10);
    await createTile(scope, {
      name: "Unpaid",
      kind: "count",
      config: { typeId, filter: `record.data.state = "open"` },
    });
    await createTile(scope, { name: "All", kind: "count", config: { typeId } });

    const [a, b, c] = await renderDashboard(scope, { now: NOW, timeZone: "UTC" });
    expect(a!.error).toBeNull();
    expect(a!.records!.map((r) => [r.title, r.line])).toEqual([
      ["Power", "$80 · 2026-03-09"],
      ["Water", "$30 · 2026-03-10"],
    ]);
    expect(a!.total).toBe(2);
    expect(b!.total).toBe(3);
    expect(b!.records).toBeUndefined();
    expect(c!.total).toBe(4);

    // A day later in Auckland, the phone bill is due too.
    const [nz] = await renderDashboard(scope, { now: NOW, timeZone: "Pacific/Auckland" });
    expect(nz!.records!.map((r) => r.title)).toEqual(["Power", "Water", "Phone"]);

    // Limit applies to the list, not the total.
    const limited = await previewTile(
      scope,
      {
        name: "x",
        kind: "records",
        config: { typeId, limit: 1, sort: { field: "amount", dir: "desc" } },
      },
      { now: NOW },
    );
    expect(limited.records!.map((r) => r.title)).toEqual(["Rent"]);
    expect(limited.total).toBe(4);
  });

  it("checks tiles on save and reports render errors per tile", async () => {
    await expect(
      createTile(scope, {
        name: "Bad",
        kind: "records",
        config: { typeId, filter: "record.data.(" },
      }),
    ).rejects.toThrow(ValidationError);
    await expect(createTile(scope, { name: "No type", kind: "count", config: {} })).rejects.toThrow(
      ValidationError,
    );
    const broken = await createTile(scope, {
      name: "Broken",
      kind: "records",
      config: { typeId, filter: `$error("nope")` },
    });
    const rendered = await renderDashboard(scope, { now: NOW });
    const mine = rendered.find((t) => t.tile.id === broken.id)!;
    expect(mine.error).toContain("nope");
    expect(rendered.filter((t) => t.error === null).length).toBeGreaterThan(0);
    await deleteTile(scope, broken.id);
  });

  it("shows inbox health", async () => {
    const add = (status: string) => scope.insert(schema.inboxItems, { text: "x", status });
    await add("triage");
    await add("triage");
    await add("new");
    await add("failed");
    await add("done");
    const log = (decidedBy: string, finalKind = "route", daysAgo = 0) =>
      scope.insert(schema.decisionLog, {
        decidedBy,
        finalKind,
        createdAt: new Date(NOW.getTime() - daysAgo * 86_400_000),
      });
    await log("rule");
    await log("rule");
    await log("llm");
    await log("user");
    await log("llm", "triage");
    await log("rule", "route", 30);

    const tile = await createTile(scope, { name: "Inbox", kind: "inbox", config: { typeId } });
    expect(tile.config).toEqual({ days: 7 });
    const rendered = (await renderDashboard(scope, { now: NOW })).find(
      (t) => t.tile.id === tile.id,
    )!;
    expect(rendered.inbox).toEqual({
      untriaged: 2,
      pending: 1,
      failed: 1,
      days: 7,
      byRule: 2,
      byModel: 1,
      byHand: 1,
    });
  });

  it("orders, updates and scopes tiles", async () => {
    const tiles = await listTiles(scope);
    const reordered = await reorderTiles(scope, [tiles.at(-1)!.id]);
    expect(reordered[0]!.id).toBe(tiles.at(-1)!.id);
    const renamed = await updateTile(scope, tiles[0]!.id, {
      name: "Renamed",
      kind: "count",
      config: { typeId, template: "ignored" },
    });
    expect(renamed.name).toBe("Renamed");
    expect(renamed.config.template).toBeNull();
    expect(await listTiles(other)).toEqual([]);
    await expect(deleteTile(other, tiles[0]!.id)).rejects.toThrow("Tile not found");
  });
});

describe("trait update diffs", () => {
  let scope: WorkspaceScope;
  let workspace: Awaited<ReturnType<typeof createWorkspace>>;

  beforeAll(async () => {
    const user = await createTestUser(db);
    workspace = await createWorkspace(db, user.id, { key: "traitdiff", name: "Traits" });
    scope = new WorkspaceScope(db, workspace.id);
  });

  it("diffs a newer trait version against a type and applies what's chosen", async () => {
    const trait = await createTrait(scope, {
      name: "Rated",
      fields: [
        { key: "rating", name: "Rating", kind: "number", options: {} },
        { key: "review", name: "Review", kind: "text", options: {} },
        { key: "link", name: "Link", kind: "url", options: {} },
      ],
    });
    const type = await createType(scope, workspace, {
      name: "Things",
      traitIds: [trait.id],
      fields: [{ key: "name", name: "Name", kind: "text", options: {} }],
    });
    await createRecord(scope, { typeId: type.id, data: { name: "A", rating: 4, review: "ok" } });
    expect(await outdatedTraits(scope)).toEqual([]);
    expect((await traitDiff(scope, { traitId: trait.id, typeId: type.id })).changes).toEqual([]);

    // v2: rename a key, change a kind, drop a field, add one.
    const [rating, review] = trait.fields as [FieldDef, FieldDef];
    const v2 = await updateTrait(scope, trait.id, {
      name: "Rated",
      fields: [
        { ...rating, key: "score", name: "Score" },
        { ...review, kind: "longText", options: {} },
        { key: "rated_on", name: "Rated on", kind: "date", options: {} },
      ],
    });
    expect(await outdatedTraits(scope)).toMatchObject([
      { typeId: type.id, traitId: trait.id, copiedVersion: 1, version: 2 },
    ]);

    const diff = await traitDiff(scope, { traitId: trait.id, typeId: type.id });
    expect(diff.copiedVersion).toBe(1);
    const by = Object.fromEntries(diff.changes.map((c) => [c.change + ":" + c.fieldKey, c]));
    expect(Object.keys(by).sort()).toEqual([
      "add:rated_on",
      "remove:link",
      "update:rating",
      "update:review",
    ]);
    expect(by["update:rating"]!.props.sort()).toEqual(["key", "name"]);
    expect(by["update:review"]!.props).toEqual(["kind"]);
    expect(by["update:review"]!.warning).toContain("converted");

    await expect(
      applyTraitDiff(scope, workspace, {
        traitId: trait.id,
        typeId: type.id,
        version: 1,
        changeIds: [],
      }),
    ).rejects.toThrow(ConflictError);
    await expect(
      applyTraitDiff(scope, workspace, {
        traitId: trait.id,
        typeId: type.id,
        version: 2,
        changeIds: ["update:nope"],
      }),
    ).rejects.toThrow(ValidationError);

    // Take the rename and the new field; keep "link" and the short review.
    const result = await applyTraitDiff(scope, workspace, {
      traitId: trait.id,
      typeId: type.id,
      version: v2.version,
      changeIds: [by["update:rating"]!.id, by["add:rated_on"]!.id],
    });
    expect(result.type.fields.map((f) => f.key)).toEqual([
      "score",
      "review",
      "link",
      "name",
      "rated_on",
    ]);
    expect(result.type.fields.filter((f) => f.trait).every((f) => f.trait!.version === 2)).toBe(
      true,
    );
    const { items } = await listRecords(scope, { typeId: type.id });
    expect(items[0]!.data).toMatchObject({ score: 4, review: "ok" });
    expect(await outdatedTraits(scope)).toEqual([]);

    // Declined changes are still visible on request.
    const after = await traitDiff(scope, { traitId: trait.id, typeId: type.id });
    expect(after.changes.map((c) => c.change).sort()).toEqual(["remove", "update"]);
  });

  it("attaches a trait to an existing type, adopting same-key fields", async () => {
    const trait = await createTrait(scope, {
      name: "Dated",
      fields: [
        { key: "when", name: "When", kind: "date", options: {} },
        { key: "where", name: "Where", kind: "text", options: {} },
      ],
    });
    const type = await createType(scope, workspace, {
      name: "Events",
      fields: [{ key: "when", name: "When it was", kind: "text", options: {} }],
    });
    await createRecord(scope, { typeId: type.id, data: { when: "2026-01-02" } });
    const diff = await traitDiff(scope, { traitId: trait.id, typeId: type.id });
    expect(diff.copiedVersion).toBeNull();
    expect(diff.changes.map((c) => [c.change, c.fieldKey])).toEqual([
      ["adopt", "when"],
      ["add", "where"],
    ]);
    const result = await applyTraitDiff(scope, workspace, {
      traitId: trait.id,
      typeId: type.id,
      version: trait.version,
      changeIds: diff.changes.map((c) => c.id),
    });
    const when = result.type.fields.find((f) => f.key === "when")!;
    expect(when).toMatchObject({ kind: "date", name: "When", trait: { id: trait.id } });
    expect(when.id).toBe(type.fields[0]!.id);
    const { items } = await listRecords(scope, { typeId: type.id });
    expect(items[0]).toMatchObject({ valid: true, data: { when: "2026-01-02" } });
  });

  it("matches older copies by key when they lack the trait field id", async () => {
    const trait = await createTrait(scope, {
      name: "Legacy",
      fields: [{ key: "note", name: "Note", kind: "text", options: {} }],
    });
    const type = await createType(scope, workspace, { name: "Old", traitIds: [trait.id] });
    // Strip the field id, as copies made before ADR 0025 have it.
    const stripped = type.fields.map((f) => ({ ...f, trait: { id: trait.id, version: 1 } }));
    await updateType(scope, workspace, { id: type.id, name: type.name, fields: stripped });
    await updateTrait(scope, trait.id, {
      name: "Legacy",
      fields: [{ ...(trait.fields[0] as FieldDef), name: "Notes" }],
    });
    const diff = await traitDiff(scope, { traitId: trait.id, typeId: type.id });
    expect(diff.changes.map((c) => [c.change, c.props])).toEqual([["update", ["name"]]]);
    await applyTraitDiff(scope, workspace, {
      traitId: trait.id,
      typeId: type.id,
      version: 2,
      changeIds: [diff.changes[0]!.id],
    });
    const now = await getType(scope, workspace, type.id);
    expect(now.fields[0]!.trait).toEqual({
      id: trait.id,
      version: 2,
      fieldId: trait.fields[0]!.id,
    });
  });
});
