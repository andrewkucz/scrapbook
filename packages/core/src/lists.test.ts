/** Lists (ADR 0043): types made from a name, records added as text, and the manual order. */
import { createTestDb } from "@scrapbook/db/testing";
import { isPlainList } from "@scrapbook/fields";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { addItems, moveItem, setItemText } from "./lists";
import { createRecord, getRecord, listRecords } from "./records";
import { WorkspaceScope } from "./scope";
import { createTestUser } from "./test-helpers";
import { createType, deleteType, getType, updateType } from "./types";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

describe("lists", () => {
  let scope: WorkspaceScope;
  let other: WorkspaceScope;
  let workspace: Awaited<ReturnType<typeof createWorkspace>>;

  beforeAll(async () => {
    const user = await createTestUser(db);
    workspace = await createWorkspace(db, user.id, { key: "lists_main", name: "Lists" });
    scope = new WorkspaceScope(db, workspace.id);
    const ws2 = await createWorkspace(db, user.id, { key: "lists_other", name: "Other" });
    other = new WorkspaceScope(db, ws2.id);
  });

  const newList = (name = "Groceries") =>
    createType(scope, workspace, { name, settings: { list: true } });
  const titles = async (typeId: string, dir: "asc" | "desc" = "asc") =>
    (await listRecords(scope, { typeId, sort: "_position", dir })).items.map((r) => r.title);

  it("needs only a name, and steps aside for a taken key", async () => {
    const a = await newList("Things");
    expect(a.fields).toMatchObject([{ key: "text", kind: "text" }]);
    expect(a.settings).toEqual({ list: true, titleField: "text" });
    expect(isPlainList(a)).toBe(true);
    const b = await newList("Things");
    expect([a.key, b.key]).toEqual(["things", "things_2"]);
    // An ordinary type still says so.
    await expect(createType(scope, workspace, { name: "Things" })).rejects.toThrow("already");
  });

  it("adds items last by default, and after a given one or first on request", async () => {
    const list = await newList("Order");
    const [a] = await addItems(scope, { typeId: list.id, texts: ["a", "  ", " b "] });
    expect(a!.data).toEqual({ text: "a" });
    expect(await titles(list.id)).toEqual(["a", "b"]);

    await addItems(scope, { typeId: list.id, texts: ["a1", "a2"], after: a!.id });
    await addItems(scope, { typeId: list.id, texts: ["top"], after: null });
    await addItems(scope, { typeId: list.id, texts: ["end"] });
    // A record made any other way also goes last.
    await createRecord(scope, { typeId: list.id, data: { text: "elsewhere" } });
    const order = ["top", "a", "a1", "a2", "b", "end", "elsewhere"];
    expect(await titles(list.id)).toEqual(order);
    expect(await titles(list.id, "desc")).toEqual(order.toReversed());
  });

  it("moves items without counting as an edit", async () => {
    const list = await newList("Moves");
    const [a, b, c] = await addItems(scope, { typeId: list.id, texts: ["a", "b", "c"] });
    const moved = await moveItem(scope, c!.id, null);
    expect(moved.position).toBe(1);
    expect(moved.updatedAt).toBe(c!.updatedAt);
    expect(await titles(list.id)).toEqual(["c", "a", "b"]);
    await moveItem(scope, c!.id, a!.id);
    expect(await titles(list.id)).toEqual(["a", "c", "b"]);
    await expect(moveItem(scope, b!.id, b!.id)).rejects.toThrow("after");
    const [stranger] = await addItems(scope, { typeId: (await newList("X")).id, texts: ["x"] });
    await expect(moveItem(scope, b!.id, stranger!.id)).rejects.toThrow("after");
  });

  it("takes several adds and moves at once", async () => {
    const list = await newList("Busy");
    const [a, b] = await addItems(scope, { typeId: list.id, texts: ["a", "b"] });
    await Promise.all([
      ...["1", "2", "3", "4", "5"].map((t) =>
        addItems(scope, { typeId: list.id, texts: [t], after: a!.id }),
      ),
      moveItem(scope, b!.id, null),
    ]);
    const { items } = await listRecords(scope, { typeId: list.id, sort: "_position", dir: "asc" });
    expect(items.map((r) => r.position)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(items.slice(0, 2).map((r) => r.title)).toEqual(["b", "a"]);
  });

  it("adds nothing when `after` is wrong", async () => {
    const list = await newList("Atomic");
    const gone = "00000000-0000-4000-8000-000000000000";
    await expect(addItems(scope, { typeId: list.id, texts: ["a"], after: gone })).rejects.toThrow(
      "after",
    );
    expect(await titles(list.id)).toEqual([]);
  });

  it("keeps items when fields are added, and follows the display field", async () => {
    const list = await newList("Grows");
    const [a] = await addItems(scope, { typeId: list.id, texts: ["first"] });
    const { type } = await updateType(scope, workspace, {
      id: list.id,
      name: list.name,
      settings: { ...list.settings, titleField: "amount" },
      fields: [
        ...list.fields,
        { key: "amount", name: "Amount", kind: "number", options: {} },
        {
          key: "stage",
          name: "Stage",
          kind: "select",
          options: { choices: [{ key: "todo", label: "To do" }] },
        },
      ],
    });
    expect(isPlainList(type)).toBe(false);
    expect((await getRecord(scope, a!.id)).data).toEqual({ text: "first" });

    const [n] = await addItems(scope, { typeId: list.id, texts: ["1,200"] });
    expect(n!.data).toEqual({ amount: 1200 });
    // What doesn't convert is kept and flagged, like any other record.
    const bad = await setItemText(scope, n!.id, "lots");
    expect(bad).toMatchObject({ valid: false, data: { amount: "lots" } });
    expect((await setItemText(scope, n!.id, " ")).data).toEqual({});

    await updateType(scope, workspace, {
      id: list.id,
      name: list.name,
      settings: { ...type.settings, titleField: "stage" },
      fields: type.fields,
    });
    const [s] = await addItems(scope, { typeId: list.id, texts: ["to do"] });
    expect(s).toMatchObject({ title: "To do", data: { stage: "todo" } });
  });

  it("becomes an ordinary type when the setting is dropped", async () => {
    const list = await newList("Was a list");
    const input = { id: list.id, name: list.name, fields: list.fields };
    const kept = await updateType(scope, workspace, input);
    expect(kept.type.settings.list).toBe(true);
    const { type } = await updateType(scope, workspace, {
      ...input,
      settings: { titleField: "text" },
    });
    expect(type.settings).toEqual({ titleField: "text" });
  });

  it("refuses a display field that text can't go into", async () => {
    const target = await newList("Target");
    const type = await createType(scope, workspace, {
      name: "Links only",
      fields: [
        {
          key: "to",
          name: "To",
          kind: "relation",
          options: { targetTypeId: target.id, multiple: false },
        },
      ],
      settings: { titleField: "to" },
    });
    await expect(addItems(scope, { typeId: type.id, texts: ["a"] })).rejects.toThrow("display");
  });

  it("stays inside the workspace", async () => {
    const list = await newList("Private");
    const [a, b] = await addItems(scope, { typeId: list.id, texts: ["a", "b"] });
    await expect(addItems(other, { typeId: list.id, texts: ["x"] })).rejects.toThrow("not found");
    await expect(setItemText(other, a!.id, "x")).rejects.toThrow("not found");
    await expect(moveItem(other, b!.id, null)).rejects.toThrow("not found");
    expect(await titles(list.id)).toEqual(["a", "b"]);
  });

  it("is deleted with its items only when asked", async () => {
    const list = await newList("Doomed");
    const [a] = await addItems(scope, { typeId: list.id, texts: ["a"] });
    await expect(deleteType(scope, workspace, list.id)).rejects.toThrow("still has records");
    await deleteType(scope, workspace, list.id, { withRecords: true });
    await expect(getType(scope, workspace, list.id)).rejects.toThrow("not found");
    await expect(getRecord(scope, a!.id)).rejects.toThrow("not found");
  });
});
