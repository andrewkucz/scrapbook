/**
 * Restoring a workspace export into a new workspace: fresh ids, references rewritten,
 * accounts left behind with a warning, nothing half-restored on failure.
 */
import { schema } from "@scrapbook/db";
import { createTestDb } from "@scrapbook/db/testing";
import { workspaceSchemaName } from "@scrapbook/fields";
import { sql } from "drizzle-orm";
import { strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { createTile, listTiles } from "./dashboard";
import { ValidationError } from "./errors";
import { addItems } from "./lists";
import { createRecord, getRecord, listRecords } from "./records";
import { WorkspaceScope } from "./scope";
import { createTestUser } from "./test-helpers";
import { createTrait } from "./traits";
import { createType, listTypes } from "./types";
import { createView, listViews } from "./views";
import { buildWorkspaceZip } from "./workspace-export";
import { readWorkspaceExport, restoreWorkspace } from "./workspace-restore";
import { createWorkspace, listWorkspaces } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());
/** Nothing is uploaded here; files are covered in files.test.ts. */
const filesDir = "/nonexistent";

describe("workspace restore", () => {
  let scope: WorkspaceScope;
  let userId: string;
  let zip: Uint8Array;
  const old: Record<string, string> = {};

  beforeAll(async () => {
    const user = await createTestUser(db);
    userId = user.id;
    const ws = await createWorkspace(db, user.id, { key: "restore_src", name: "Source" });
    scope = new WorkspaceScope(db, ws.id);

    const trait = await createTrait(scope, {
      name: "Scored",
      fields: [{ key: "score", name: "Score", kind: "number", options: {} }],
    });
    const people = await createType(scope, ws, {
      name: "People",
      fields: [{ key: "name", name: "Name", kind: "text", options: {} }],
    });
    const items = await createType(scope, ws, {
      name: "Items",
      traitIds: [trait.id],
      fields: [
        { key: "name", name: "Name", kind: "text", options: {} },
        {
          key: "by",
          name: "By",
          kind: "relation",
          options: { targetTypeId: people.id, multiple: true },
        },
        { key: "ref", name: "Ref", kind: "externalRef", options: { provider: "src" } },
      ],
    });
    old.people = people.id;
    old.items = items.id;
    old.trait = trait.id;
    const ann = await createRecord(scope, { typeId: people.id, data: { name: "Ann" } });
    const bo = await createRecord(scope, { typeId: people.id, data: { name: "Bo" } });
    const thing = await createRecord(scope, {
      typeId: items.id,
      data: { name: "Thing", by: [bo.id, ann.id], score: 3, ref: { provider: "src", id: "x1" } },
    });
    old.thing = thing.id;
    await createRecord(scope, { typeId: null, data: { url: "https://example.com/a" } });

    const account = await scope.insert(schema.accounts, {
      provider: "hook",
      label: "Hook key",
      credentialType: "apiKey",
      credentials: "ciphertext",
    });
    const dest = await scope.insert(schema.destinations, {
      name: "Send it",
      actionId: "webhook:hook:post",
      accountId: account.id,
      mapping: "{ 'name': record.title }",
      typeId: items.id,
    });
    const parent = await scope.insert(schema.routes, { key: "things", label: "Things" });
    const child = await scope.insert(schema.routes, {
      key: "items",
      label: "Items",
      parentId: parent.id,
      typeId: items.id,
      destinationId: dest.id,
    });
    old.child = child.id;
    await scope.insert(schema.rules, {
      name: "Example host",
      condition: `host = "example.com"`,
      outcome: { kind: "route", routeId: child.id },
    });
    await scope.insert(schema.triggers, {
      name: "On score",
      typeId: items.id,
      condition: "record.data.score > 2",
      destinationId: dest.id,
    });
    await createView(scope, {
      typeId: items.id,
      name: "Board",
      kind: "list",
      config: {},
    });
    await createTile(scope, {
      name: "Recent items",
      kind: "records",
      config: { typeId: items.id },
    });

    zip = (await buildWorkspaceZip(scope, filesDir)).zip;
  });

  it("reads exports and rejects other files", () => {
    expect(readWorkspaceExport(zip).workspace.name).toBe("Source");
    expect(() => readWorkspaceExport(strToU8("hello"))).toThrow(ValidationError);
    expect(() => readWorkspaceExport(zipSync({ "a.txt": strToU8("x") }))).toThrow(
      "no workspace.json",
    );
    expect(() =>
      readWorkspaceExport(
        strToU8(
          JSON.stringify({ format: "scrapbook-workspace-export", version: 9, workspace: {} }),
        ),
      ),
    ).toThrow("isn't supported");
  });

  it("keeps the manual order of a list", async () => {
    const ws = await createWorkspace(db, userId, { key: "restore_list", name: "Lists" });
    const from = new WorkspaceScope(db, ws.id);
    const list = await createType(from, ws, { name: "Ordered", settings: { list: true } });
    const [a] = await addItems(from, { typeId: list.id, texts: ["b", "c"] });
    await addItems(from, { typeId: list.id, texts: ["a"], after: null });
    await addItems(from, { typeId: list.id, texts: ["b2"], after: a!.id });
    const exported = (await buildWorkspaceZip(from, filesDir)).zip;

    const restored = await restoreWorkspace(db, userId, exported, { filesDir });
    const there = new WorkspaceScope(db, restored.workspace.id);
    const copy = (await listTypes(there, restored.workspace)).find((t) => t.key === "ordered")!;
    const { items } = await listRecords(there, { typeId: copy.id, sort: "_position", dir: "asc" });
    expect(items.map((r) => r.title)).toEqual(["a", "b", "b2", "c"]);
  });

  it("restores everything into a new workspace with new ids", async () => {
    const before = (await listWorkspaces(db, userId)).length;
    const result = await restoreWorkspace(db, userId, zip, { filesDir });
    expect(result.workspace.name).toBe("Source (restored)");
    expect(result.workspace.key).not.toBe("restore_src");
    expect((await listWorkspaces(db, userId)).length).toBe(before + 1);
    expect(result.counts).toMatchObject({
      traits: 2, // Scored plus the seeded default
      types: 2,
      records: 4,
      routes: 2,
      rules: 1,
      destinations: 1,
      triggers: 1,
      views: 1,
      dashboardTiles: 1,
    });
    expect(result.warnings).toEqual(['destinations "Send it" needs its account connected again']);

    const restored = new WorkspaceScope(db, result.workspace.id);
    const types = await listTypes(restored, result.workspace);
    const items = types.find((t) => t.key === "items")!;
    const people = types.find((t) => t.key === "people")!;
    expect(items.id).not.toBe(old.items);
    const by = items.fields.find((f) => f.key === "by")!;
    expect(by.kind === "relation" && by.options.targetTypeId).toBe(people.id);
    const traits = await restored.findMany(schema.traits);
    const score = items.fields.find((f) => f.key === "score")!;
    expect(traits.map((t) => t.id)).toContain(score.trait!.id);
    expect(score.trait!.id).not.toBe(old.trait);

    const { items: recs } = await listRecords(restored, { typeId: items.id });
    expect(recs).toHaveLength(1);
    const thing = await getRecord(restored, recs[0]!.id);
    expect(thing.id).not.toBe(old.thing);
    expect(thing.valid).toBe(true);
    expect(thing.relations.by!.map((r) => r.title)).toEqual(["Bo", "Ann"]);
    expect(thing.externalRefs).toMatchObject([{ provider: "src", externalId: "x1" }]);

    const routes = await restored.findMany(schema.routes);
    const child = routes.find((r) => r.key === "items")!;
    expect(child.id).not.toBe(old.child);
    expect(child.parentId).toBe(routes.find((r) => r.key === "things")!.id);
    expect(child.typeId).toBe(items.id);
    const [rule] = await restored.findMany(schema.rules);
    expect(rule!.outcome).toEqual({ kind: "route", routeId: child.id });
    const [dest] = await restored.findMany(schema.destinations);
    expect(dest!.accountId).toBeNull();
    expect(child.destinationId).toBe(dest!.id);
    expect((await listViews(restored, items.id))[0]!.name).toBe("Board");
    expect((await listTiles(restored))[0]!.config.typeId).toBe(items.id);

    // The SQL view exists in the new workspace's schema.
    const { rows } = await db.execute<Record<string, unknown>>(
      sql.raw(`select _title from ${workspaceSchemaName(result.workspace.key)}.items`),
    );
    expect(rows).toEqual([{ _title: "Thing" }]);

    // The source is untouched.
    expect((await listRecords(scope, {})).total).toBe(4);
  });

  it("leaves nothing behind when a restore fails", async () => {
    const data = JSON.parse(
      new TextDecoder().decode(
        new Uint8Array(
          Object.values(
            (await import("fflate")).unzipSync(zip, { filter: (f) => f.name === "workspace.json" }),
          )[0]!,
        ),
      ),
    ) as { routes: { parentId: string | null }[] };
    // Two routes with the same key break the unique index mid-restore.
    data.routes.push({ ...data.routes[0]!, id: crypto.randomUUID() } as never);
    const before = (await listWorkspaces(db, userId)).length;
    await expect(
      restoreWorkspace(db, userId, strToU8(JSON.stringify(data)), { name: "Broken", filesDir }),
    ).rejects.toThrow("couldn't be restored");
    expect((await listWorkspaces(db, userId)).length).toBe(before);
  });
});
