import { schema } from "@scrapbook/db";
import { TEST_DATABASE_URL, createTestDb } from "@scrapbook/db/testing";
import type { FieldDefInput } from "@scrapbook/fields";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { NotFoundError, ValidationError } from "./errors";
import { JobRuntime } from "./jobs";
import { createRecord, deleteRecord, getRecord, listRecords, updateRecord } from "./records";
import { WorkspaceScope } from "./scope";
import { createTestUser } from "./test-helpers";
import { createTrait, listTraits, updateTrait } from "./traits";
import {
  TYPE_MIGRATE_JOB,
  createType,
  deleteType,
  getType,
  listTypes,
  previewKindChange,
  typeMigrationJob,
  updateType,
} from "./types";
import {
  type Workspace,
  createWorkspace,
  dropOrphanWorkspaceSchemas,
  ensureDefaultWorkspace,
} from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

type Ctx = { ws: Workspace; scope: WorkspaceScope };
async function newWorkspace(key: string): Promise<Ctx> {
  const user = await createTestUser(db);
  const ws = await createWorkspace(db, user.id, { key, name: key });
  return { ws, scope: new WorkspaceScope(db, ws.id) };
}

const fields = (...defs: FieldDefInput[]) => defs as never;

describe("workspaces", () => {
  it("seed a Trackable trait and a view schema on creation", async () => {
    const { ws, scope } = await newWorkspace("seeded");
    expect((await listTraits(scope)).map((t) => t.key)).toEqual(["trackable"]);
    const { rows } = await db.execute<Record<string, unknown>>(
      sql`select 1 from information_schema.schemata where schema_name = ${`ws_${ws.key}`}`,
    );
    expect(rows).toHaveLength(1);
  });

  it("give every workspace a globally unique key, since it names a schema", async () => {
    const one = await createTestUser(db);
    const two = await createTestUser(db);
    const [a] = await ensureDefaultWorkspace(db, one.id);
    const [b] = await ensureDefaultWorkspace(db, two.id);
    expect(a!.key).not.toEqual(b!.key);
    const shared = await createWorkspace(db, one.id, { name: "Shared name" });
    const again = await createWorkspace(db, two.id, { name: "Shared name" });
    expect([shared.key, again.key]).toEqual(["shared_name", "shared_name_2"]);
    await expect(createWorkspace(db, two.id, { key: "shared_name", name: "X" })).rejects.toThrow(
      /already exists/,
    );
  });

  it("seed the default workspace too", async () => {
    const user = await createTestUser(db);
    const [personal] = await ensureDefaultWorkspace(db, user.id);
    expect(await listTraits(new WorkspaceScope(db, personal!.id))).toHaveLength(1);
  });
});

describe("workspace isolation", () => {
  let a: Ctx;
  let b: Ctx;
  let typeA: string;
  let recordA: string;

  beforeAll(async () => {
    a = await newWorkspace("iso_a");
    b = await newWorkspace("iso_b");
    typeA = (
      await createType(a.scope, a.ws, {
        name: "Things",
        fields: fields({ id: "t", key: "title", name: "Title", kind: "text" }),
      })
    ).id;
    recordA = (await createRecord(a.scope, { typeId: typeA, data: { title: "secret" } })).id;
  });

  it("hides types, traits and records of other workspaces", async () => {
    expect(await listTypes(b.scope, b.ws)).toEqual([]);
    expect((await listRecords(b.scope, {})).total).toBe(0);
    await expect(getType(b.scope, b.ws, typeA)).rejects.toThrow(NotFoundError);
    await expect(getRecord(b.scope, recordA)).rejects.toThrow(NotFoundError);
    await expect(updateRecord(b.scope, recordA, { title: "x" })).rejects.toThrow(NotFoundError);
    expect(await deleteRecord(b.scope, recordA)).toBe(false);
    const traitsA = await listTraits(a.scope);
    await expect(updateTrait(b.scope, traitsA[0]!.id, { name: "x", fields: [] })).rejects.toThrow(
      NotFoundError,
    );
  });

  it("can't create records of another workspace's type", async () => {
    await expect(createRecord(b.scope, { typeId: typeA, data: {} })).rejects.toThrow(NotFoundError);
  });

  it("can't use another workspace's traits or relation targets", async () => {
    const [traitA] = await listTraits(a.scope);
    await expect(createType(b.scope, b.ws, { name: "X", traitIds: [traitA!.id] })).rejects.toThrow(
      NotFoundError,
    );
    await expect(
      createType(b.scope, b.ws, {
        name: "Y",
        fields: fields({
          id: "r",
          key: "r",
          name: "R",
          kind: "relation",
          options: { targetTypeId: typeA },
        }),
      }),
    ).rejects.toThrow(ValidationError);
  });

  it("can't link to a record in another workspace", async () => {
    const targetB = await createType(b.scope, b.ws, { name: "Targets" });
    const holder = await createType(b.scope, b.ws, {
      name: "Holders",
      fields: fields({
        id: "r",
        key: "r",
        name: "R",
        kind: "relation",
        options: { targetTypeId: targetB.id },
      }),
    });
    const rec = await createRecord(b.scope, { typeId: holder.id, data: { r: [recordA] } });
    expect(rec.valid).toBe(false);
    expect(rec.data.r).toEqual([]);
    const { rows } = await db.execute<Record<string, unknown>>(
      sql`select count(*)::int as n from links where to_id = ${recordA}`,
    );
    expect(rows[0]).toEqual({ n: 0 });
  });

  it("drops workspace schemas nobody owns, but never ones with tables", async () => {
    await db.execute(sql.raw("create schema if not exists ws_orphan_views"));
    await db.execute(sql.raw("create or replace view ws_orphan_views.v as select 1 as x"));
    await db.execute(sql.raw("create schema if not exists ws_orphan_tables"));
    await db.execute(sql.raw("create table if not exists ws_orphan_tables.t (x int)"));
    const dropped = await dropOrphanWorkspaceSchemas(db);
    expect(dropped).toContain("ws_orphan_views");
    expect(dropped).not.toContain("ws_orphan_tables");
    const left = await db.execute<{ n: string }>(
      sql`select nspname as n from pg_namespace where nspname like 'ws\_orphan%'`,
    );
    expect(left.rows.map((r) => r.n)).toEqual(["ws_orphan_tables"]);
    await db.execute(sql.raw("drop schema ws_orphan_tables cascade"));
  });

  it("generates separate SQL views per workspace", async () => {
    const { rows: inA } = await db.execute<Record<string, unknown>>(
      sql.raw(`select _title from ws_iso_a.things`),
    );
    expect(inA).toEqual([{ _title: "secret" }]);
    await expect(db.execute(sql.raw(`select * from ws_iso_b.things`))).rejects.toThrow();
  });
});

describe("types and records", () => {
  let c: Ctx;
  let people: string;
  let items: string;

  beforeAll(async () => {
    c = await newWorkspace("kernel");
    people = (
      await createType(c.scope, c.ws, {
        name: "People",
        fields: fields({ id: "n", key: "name", name: "Name", kind: "text", required: true }),
      })
    ).id;
    const [trackable] = await listTraits(c.scope);
    items = (
      await createType(c.scope, c.ws, {
        name: "Items",
        traitIds: [trackable!.id],
        fields: fields(
          { id: "t", key: "title", name: "Title", kind: "text", required: true },
          { id: "y", key: "year", name: "Year", kind: "number", options: { integer: true } },
          { id: "s", key: "score", name: "Score", kind: "rating" },
          {
            id: "w",
            key: "who",
            name: "Who",
            kind: "relation",
            options: { targetTypeId: people, multiple: true },
          },
          { id: "e", key: "ref", name: "Ref", kind: "externalRef", options: { provider: "acme" } },
        ),
      })
    ).id;
  });

  it("copies trait fields with provenance on create, and keeps them when the trait changes", async () => {
    const type = await getType(c.scope, c.ws, items);
    const [trackable] = await listTraits(c.scope);
    const fromTrait = type.fields.filter((f) => f.trait);
    expect(fromTrait.map((f) => f.key)).toEqual(["status", "started", "finished"]);
    expect(fromTrait[0]!.trait).toEqual({ id: trackable!.id, version: 1, fieldId: "status" });

    const edited = await updateTrait(c.scope, trackable!.id, { name: "Trackable", fields: [] });
    expect(edited.version).toBe(2);
    expect((await getType(c.scope, c.ws, items)).fields.filter((f) => f.trait)).toHaveLength(3);
  });

  it("saves invalid records leniently and lists them as needing fixing", async () => {
    const bad = await createRecord(c.scope, {
      typeId: items,
      data: { year: "soon", status: "nope" },
    });
    expect(bad.valid).toBe(false);
    expect(
      bad.issues.map((i) => i.field).sort((x, y) => String(x).localeCompare(String(y))),
    ).toEqual(["status", "title", "year"]);
    expect(bad.data.year).toBe("soon"); // kept, not dropped
    const fixing = await listRecords(c.scope, { needsFixing: true, typeId: items });
    expect(fixing.items.map((r) => r.id)).toContain(bad.id);

    const fixed = await updateRecord(c.scope, bad.id, {
      title: "Fixed",
      year: 2020,
      status: "done",
    });
    expect(fixed).toMatchObject({ valid: true, issues: [], title: "Fixed" });
  });

  it("rejects invalid records on strict types", async () => {
    const strict = await createType(c.scope, c.ws, {
      name: "Strict",
      settings: { strict: true },
      fields: fields({ id: "t", key: "title", name: "Title", kind: "text", required: true }),
    });
    await expect(createRecord(c.scope, { typeId: strict.id, data: {} })).rejects.toThrow(
      ValidationError,
    );
  });

  it("stores relations in links and resolves their titles", async () => {
    const ada = await createRecord(c.scope, { typeId: people, data: { name: "Ada" } });
    const bob = await createRecord(c.scope, { typeId: people, data: { name: "Bob" } });
    const rec = await createRecord(c.scope, {
      typeId: items,
      data: { title: "Linked", who: [bob.id, ada.id] },
    });
    expect(rec.data.who).toEqual([bob.id, ada.id]);
    expect(rec.relations.who!.map((r) => r.title)).toEqual(["Bob", "Ada"]);
    const { rows } = await db.execute<Record<string, unknown>>(
      sql`select data from records where id = ${rec.id}`,
    );
    expect((rows[0] as { data: object }).data).not.toHaveProperty("who");

    const cleared = await updateRecord(c.scope, rec.id, { who: null });
    expect(cleared.data.who).toEqual([]);
    const kept = await updateRecord(c.scope, rec.id, { who: [ada.id] });
    const untouched = await updateRecord(c.scope, rec.id, { title: "Renamed" });
    expect(untouched.data.who).toEqual(kept.data.who);

    await deleteRecord(c.scope, ada.id);
    expect((await getRecord(c.scope, rec.id)).data.who).toEqual([]);
  });

  it("flags relation targets of the wrong type", async () => {
    const other = await createRecord(c.scope, { typeId: items, data: { title: "Not a person" } });
    const rec = await createRecord(c.scope, {
      typeId: items,
      data: { title: "x", who: [other.id] },
    });
    expect(rec.issues.map((i) => i.field)).toContain("who");
  });

  it("flags duplicate external refs", async () => {
    const first = await createRecord(c.scope, { typeId: items, data: { title: "One", ref: "42" } });
    expect(first.valid).toBe(true);
    expect(first.data.ref).toEqual({ provider: "acme", id: "42" });
    const dupe = await createRecord(c.scope, { typeId: items, data: { title: "Two", ref: "42" } });
    expect(dupe.issues).toEqual([
      { field: "ref", message: "Ref: another record already has acme id 42" },
    ]);
    expect((await updateRecord(c.scope, first.id, { title: "One again" })).valid).toBe(true);
  });

  it("exposes a per-type view that plain SQL can query, even with bad data", async () => {
    await createRecord(c.scope, {
      typeId: items,
      data: { title: "View me", year: 1999, score: 4, status: "want", started: "2024-02-30" },
    });
    const { rows } = await db.execute<Record<string, unknown>>(
      sql.raw(
        `select _title, _valid, year, score, status, started, who from ws_kernel.items where _title = 'View me'`,
      ),
    );
    expect(rows).toEqual([
      {
        _title: "View me",
        _valid: false,
        year: "1999",
        score: "4",
        status: "want",
        started: null,
        who: [],
      },
    ]);
    // Typed columns: numbers are numeric, dates are dates.
    const { rows: types } = await db.execute<Record<string, unknown>>(
      sql.raw(
        `select pg_typeof(year)::text as y, pg_typeof(started)::text as d from ws_kernel.items limit 1`,
      ),
    );
    expect(types[0]).toEqual({ y: "numeric", d: "date" });
  });

  it("sorts by field values", async () => {
    const { items: sorted } = await listRecords(c.scope, {
      typeId: items,
      sort: "year",
      dir: "asc",
    });
    const years = sorted.map((r) => r.data.year).filter((y) => typeof y === "number");
    expect(years).toEqual([...years].sort((x, y) => (x as number) - (y as number)));
    await expect(listRecords(c.scope, { sort: "bad key;" })).rejects.toThrow(ValidationError);
  });
});

describe("type changes", () => {
  let c: Ctx;
  let typeId: string;
  let recId: string;

  beforeAll(async () => {
    c = await newWorkspace("changes");
    const t = await createType(c.scope, c.ws, {
      name: "Notes",
      fields: fields(
        { id: "t", key: "title", name: "Title", kind: "text" },
        { id: "n", key: "amount", name: "Amount", kind: "text" },
        { id: "k", key: "kind", name: "Kind", kind: "text" },
      ),
    });
    typeId = t.id;
    recId = (await createRecord(c.scope, { typeId, data: { title: "a", amount: "12", kind: "x" } }))
      .id;
    await createRecord(c.scope, { typeId, data: { title: "b", amount: "lots" } });
  });

  it("previews a kind change", async () => {
    const preview = await previewKindChange(c.scope, typeId, "n", {
      id: "n",
      key: "amount",
      name: "Amount",
      kind: "number",
      options: {},
    });
    expect(preview).toMatchObject({ total: 2, converted: 1, failed: 1 });
  });

  it("renames keys and converts kinds inline, flagging failures", async () => {
    const current = await getType(c.scope, c.ws, typeId);
    const next = current.fields.map((f) =>
      f.id === "n"
        ? { ...f, key: "qty", kind: "number" as const, options: {} }
        : f.id === "k"
          ? { ...f, required: true }
          : f,
    );
    const { changes, jobId, type } = await updateType(c.scope, c.ws, {
      id: typeId,
      name: "Notes",
      fields: next as never,
    });
    expect(jobId).toBeNull();
    expect(type.version).toBe(2);
    expect(changes.map((x) => x.change).sort((x, y) => String(x).localeCompare(String(y)))).toEqual(
      ["kindChanged", "optionsChanged", "renamed"],
    );

    const { items } = await listRecords(c.scope, { typeId, sort: "_title", dir: "asc" });
    expect(items[0]!.data).toEqual({ title: "a", qty: 12, kind: "x" });
    expect(items[0]!.valid).toBe(true);
    expect(items[1]!.data).toEqual({ title: "b", qty: "lots" });
    expect(
      items[1]!.issues.map((i) => i.field).sort((x, y) => String(x).localeCompare(String(y))),
    ).toEqual(["kind", "qty"]);

    const { rows } = await db.execute<Record<string, unknown>>(
      sql.raw(`select qty from ws_changes.notes order by _title`),
    );
    expect(rows).toEqual([{ qty: "12" }, { qty: null }]);
  });

  it("runs the migration as a pg-boss job when a runtime is given", async () => {
    const runtime = new JobRuntime([typeMigrationJob((id) => new WorkspaceScope(db, id))], {
      connectionString: TEST_DATABASE_URL,
    });
    await runtime.start();
    try {
      const current = await getType(c.scope, c.ws, typeId);
      const next = current.fields.map((f) => (f.id === "t" ? { ...f, key: "label" } : f));
      const { jobId } = await updateType(
        c.scope,
        c.ws,
        { id: typeId, name: "Notes", fields: next },
        runtime,
      );
      expect(jobId).toBeTruthy();
      const deadline = Date.now() + 15_000;
      let state = "";
      while (Date.now() < deadline && state !== "completed") {
        state = (await runtime.getJob(TYPE_MIGRATE_JOB, jobId!, c.ws.id))?.state ?? "";
        await new Promise((r) => setTimeout(r, 200));
      }
      expect(state).toBe("completed");
      expect((await getRecord(c.scope, recId)).data).toMatchObject({ label: "a" });
    } finally {
      await runtime.stop();
    }
  });

  it("refuses to delete a type with records, then drops the view when empty", async () => {
    await expect(deleteType(c.scope, c.ws, typeId)).rejects.toThrow(/still has records/);
    const empty = await createType(c.scope, c.ws, { name: "Empty" });
    expect(await deleteType(c.scope, c.ws, empty.id)).toBe(true);
    await expect(db.execute(sql.raw(`select * from ws_changes.empty`))).rejects.toThrow();
  });

  it("accepts traits defined from the API", async () => {
    const trait = await createTrait(c.scope, {
      name: "Rated",
      fields: [{ id: "r", key: "stars", name: "Stars", kind: "rating", options: { max: 10 } }],
    });
    const t = await createType(c.scope, c.ws, { name: "With trait", traitIds: [trait.id] });
    expect(t.fields[0]).toMatchObject({ key: "stars", trait: { id: trait.id, version: 1 } });
    await expect(
      createTrait(c.scope, {
        name: "Bad",
        fields: [
          {
            id: "x",
            key: "x",
            name: "X",
            kind: "relation",
            options: { targetTypeId: typeId, multiple: false },
          },
        ],
      }),
    ).rejects.toThrow(ValidationError);
  });

  it("fills in missing field ids", async () => {
    const t = await createType(c.scope, c.ws, {
      name: "No ids",
      fields: [
        { key: "a", name: "A", kind: "text", options: {} },
        { key: "b", name: "B", kind: "number", options: {} },
      ],
    });
    expect(t.fields.map((f) => f.id)).toEqual([expect.any(String), expect.any(String)]);
    expect(t.fields[0]!.id).not.toEqual(t.fields[1]!.id);
  });

  it("names the field and traits when keys collide", async () => {
    const one = await createTrait(c.scope, {
      name: "One",
      fields: [{ key: "shared", name: "Shared", kind: "text", options: {} }],
    });
    const two = await createTrait(c.scope, {
      name: "Two",
      fields: [{ key: "shared", name: "Shared", kind: "date", options: {} }],
    });
    await expect(
      createType(c.scope, c.ws, { name: "Clash", traitIds: [one.id, two.id] }),
    ).rejects.toThrow(/"One" and "Two" both have a field with key "shared"/);
    const err = await createType(c.scope, c.ws, {
      name: "Clash 2",
      traitIds: [one.id],
      fields: [{ key: "shared", name: "Again", kind: "text", options: {} }],
    }).catch((e: ValidationError) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).message).toBe(
      `Field "Again" has key "shared", which trait "One" also has`,
    );
  });
});

describe("records table", () => {
  it("keeps every kernel row's workspace_id consistent", async () => {
    const { rows } = await db.execute<Record<string, unknown>>(sql`
      select count(*)::int as n from ${schema.links} l
      join ${schema.records} r on r.id = l.from_id
      where r.workspace_id <> l.workspace_id`);
    expect(rows[0]).toEqual({ n: 0 });
  });
});
