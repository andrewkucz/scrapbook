/** Record filters against Postgres (ADR 0041): every kind's operators, and bad input. */
import { createTestDb } from "@scrapbook/db/testing";
import type { FieldListInput, Filter } from "@scrapbook/fields";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { createRecord, deleteRecord, listRecords } from "./records";
import { WorkspaceScope } from "./scope";
import { createTestUser } from "./test-helpers";
import { createType } from "./types";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

const choices = [
  { key: "todo", label: "To do" },
  { key: "done", label: "Done" },
];
const FIELDS = [
  { key: "name", name: "Name", kind: "text", options: {} },
  { key: "size", name: "Size", kind: "number", options: {} },
  { key: "takes", name: "Takes", kind: "duration", options: { unit: "minutes" } },
  { key: "due", name: "Due", kind: "date", options: {} },
  { key: "starts", name: "Starts", kind: "datetime", options: { timeZone: "America/New_York" } },
  { key: "state", name: "State", kind: "status", options: { choices } },
  { key: "tags", name: "Tags", kind: "multiSelect", options: { choices } },
  { key: "ref", name: "Ref", kind: "externalRef", options: { provider: "x" } },
  { key: "place", name: "Place", kind: "geo", options: {} },
] as FieldListInput;

describe("record filters", () => {
  let scope: WorkspaceScope;
  let typeId: string;
  let linkerId: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    const user = await createTestUser(db);
    const workspace = await createWorkspace(db, user.id, { key: "filters", name: "Filters" });
    scope = new WorkspaceScope(db, workspace.id);
    typeId = (await createType(scope, workspace, { name: "Things", fields: FIELDS })).id;
    const add = async (name: string, data: Record<string, unknown>) => {
      ids[name] = (await createRecord(scope, { typeId, data: { name, ...data } })).id;
    };
    await add("a", {
      size: 10,
      takes: 90,
      due: "2026-07-01",
      // 11 pm on July 1 in New York, July 2 in UTC.
      starts: "2026-07-02T03:00:00Z",
      state: "todo",
      tags: ["todo", "done"],
      ref: { provider: "x", id: "A1" },
      place: { lat: 0, lng: 179.9 },
    });
    await add("b", {
      size: 9,
      takes: 30,
      due: "2026-07-10",
      starts: "2026-07-02T15:00:00Z",
      state: "done",
      tags: ["done"],
      place: { lat: 52.37, lng: 4.9 },
    });
    await add("50% off", {
      size: "lots",
      due: "whenever",
      state: "x".repeat(5000),
      place: "nowhere",
    });

    linkerId = (
      await createType(scope, workspace, {
        name: "Linkers",
        fields: [
          { key: "name", name: "Name", kind: "text", options: {} },
          {
            key: "things",
            name: "Things",
            kind: "relation",
            options: { targetTypeId: typeId, multiple: true },
          },
        ] as FieldListInput,
      })
    ).id;
    const link = (name: string, things: string[]) =>
      createRecord(scope, { typeId: linkerId, data: { name, things } });
    await link("both", [ids.a!, ids.b!]);
    await link("one", [ids.a!]);
    await link("none", []);
    const gone = await createRecord(scope, { typeId, data: { name: "gone" } });
    await link("dangling", [gone.id]);
    await deleteRecord(scope, gone.id);
  });

  const run = async (filters: Filter[], type: string | undefined = typeId) =>
    (await listRecords(scope, { typeId: type, filters, sort: "_title", dir: "asc" })).items.map(
      (r) => r.title,
    );
  const find = (field: string, op: Filter["op"], value?: Filter["value"], timeZone?: string) =>
    run([{ field, op, value, timeZone }]);

  it("matches text, ignoring case and taking % literally", async () => {
    expect(await find("name", "contains", "% OFF")).toEqual(["50% off"]);
    expect(await find("name", "notContains", "%")).toEqual(["a", "b"]);
    expect(await find("name", "eq", "A")).toEqual(["a"]);
    expect(await find("name", "ne", "a")).toEqual(["50% off", "b"]);
    expect(await find("ref", "eq", "a1")).toEqual(["a"]);
  });

  it("compares numbers as numbers; unreadable values match only negations", async () => {
    expect(await find("size", "gt", 9)).toEqual(["a"]);
    expect(await find("size", "lte", "10")).toEqual(["a", "b"]);
    expect(await find("size", "ne", 10)).toEqual(["50% off", "b"]);
    expect(await find("takes", "gte", "1h 30m")).toEqual(["a"]);
  });

  it("compares dates and whole days in a time zone", async () => {
    expect(await find("due", "lt", "2026-07-10")).toEqual(["a"]);
    expect(await find("starts", "eq", "2026-07-01")).toEqual(["a"]);
    expect(await find("starts", "eq", "2026-07-02")).toEqual(["b"]);
    expect(await find("starts", "eq", "2026-07-02", "UTC")).toEqual(["a", "b"]);
    expect(await find("starts", "lte", "2026-07-01")).toEqual(["a"]);
    expect(await find("starts", "gt", "2026-07-01")).toEqual(["b"]);
    expect(await find("starts", "gt", "2026-07-02T03:00:00Z")).toEqual(["b"]);
    expect(await find("_createdAt", "gte", "today-1")).toHaveLength(3);
    expect(await find("_createdAt", "gt", "today+1")).toEqual([]);
  });

  it("matches choices by key or label", async () => {
    expect(await find("state", "in", ["To do"])).toEqual(["a"]);
    expect(await find("state", "notIn", "todo")).toEqual(["50% off", "b"]);
    expect(await find("tags", "in", ["todo", "done"])).toEqual(["a", "b"]);
    expect(await find("tags", "all", ["todo", "done"])).toEqual(["a"]);
    expect(await find("tags", "notIn", ["todo"])).toEqual(["50% off", "b"]);
  });

  it("follows relations to records that still exist", async () => {
    const links = (op: Filter["op"], value?: string[]) =>
      run([{ field: "things", op, value }], linkerId);
    expect(await links("in", [ids.b!])).toEqual(["both"]);
    expect(await links("all", [ids.a!, ids.b!])).toEqual(["both"]);
    expect(await links("notIn", [ids.b!])).toEqual(["dangling", "none", "one"]);
    expect(await links("empty")).toEqual(["dangling", "none"]);
    expect(await links("notEmpty")).toEqual(["both", "one"]);
  });

  it("finds places by distance, across the date line and over the poles", async () => {
    expect(await find("place", "near", { lat: 52.09, lng: 5.12, km: 40 })).toEqual(["b"]);
    expect(await find("place", "near", { lat: 52.09, lng: 5.12, km: 30 })).toEqual([]);
    expect(await find("place", "near", { lat: 0, lng: -179.9, km: 25 })).toEqual(["a"]);
    expect(await find("place", "near", { lat: 89.9, lng: -170, km: 4300 })).toEqual(["b"]);
    expect(await find("place", "near", { lat: 0, lng: 0, km: 20_100 })).toEqual(["a", "b"]);
  });

  it("combines filters, and tells empty from unreadable", async () => {
    expect(
      await run([
        { field: "size", op: "gt", value: 1 },
        { field: "state", op: "in", value: ["done"] },
      ]),
    ).toEqual(["b"]);
    expect(await find("ref", "empty")).toEqual(["50% off", "b"]);
    expect(await find("size", "empty")).toEqual([]);
    const { total } = await listRecords(scope, {
      typeId,
      filters: [{ field: "size", op: "notEmpty" }],
      limit: 1,
    });
    expect(total).toBe(3);
  });

  it("explains filters it can't run", async () => {
    await expect(find("nope", "eq", 1)).rejects.toThrow(/no such field/);
    await expect(find("size", "contains", "1")).rejects.toThrow(/"Size": can't filter/);
    await expect(find("size", "gt", "big")).rejects.toThrow(/not a number/);
    await expect(find("state", "in", ["nope"])).rejects.toThrow(/not one of the choices/);
    await expect(find("due", "lt", "2026-02-31")).rejects.toThrow(/not a date/);
    await expect(find("name", "eq")).rejects.toThrow(/needs a value/);
    await expect(
      listRecords(scope, { filters: [{ field: "size", op: "gt", value: 1 }] }),
    ).rejects.toThrow(/need a type/);
    const all = await listRecords(scope, {
      filters: [{ field: "_title", op: "eq", value: "one" }],
    });
    expect(all.total).toBe(1);
  });
});
