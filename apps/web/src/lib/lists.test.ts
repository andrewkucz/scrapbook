import type { RecordItem } from "@scrapbook/contract";
import { type FieldDef, itemText } from "@scrapbook/fields/defs";
import { describe, expect, it } from "vite-plus/test";

import {
  afterForDrop,
  hasMoreThanText,
  insertItems,
  moveItem,
  removeItem,
  splitItems,
} from "./lists";

const text: FieldDef = { id: "f1", key: "text", name: "Text", kind: "text", options: {} };
const stage: FieldDef = {
  id: "f2",
  key: "stage",
  name: "Stage",
  kind: "select",
  options: { choices: [{ key: "todo", label: "To do" }] },
};

const rec = (id: string, data: Record<string, unknown> = { text: id }): RecordItem => ({
  id,
  typeId: null,
  title: id,
  data,
  valid: true,
  issues: [],
  relations: {},
  externalRefs: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});
const list = (...ids: string[]) => ({ items: ids.map((id) => rec(id)), total: ids.length });
const ids = (l: { items: RecordItem[] }) => l.items.map((r) => r.id).join("");

describe("splitItems", () => {
  it("drops blank lines and list markers", () => {
    expect(splitItems("- milk\r\n\n* eggs\n• tea\n1. rice\n2) oats\n- [ ] soap\n  jam ")).toEqual([
      "milk",
      "eggs",
      "tea",
      "rice",
      "oats",
      "soap",
      "jam",
    ]);
  });
  it("leaves text that only looks like a marker", () => {
    expect(splitItems("-5 degrees\n2001: A Space Odyssey\n3.5mm cable\n1984")).toEqual([
      "-5 degrees",
      "2001: A Space Odyssey",
      "3.5mm cable",
      "1984",
    ]);
  });
});

describe("itemText", () => {
  it("uses stored text in full, and the title for other kinds", () => {
    const long = "x".repeat(600);
    expect(itemText({ ...rec("a", { text: long }), title: "x" }, text)).toBe(long);
    expect(itemText({ ...rec("a", { stage: "todo" }), title: "To do" }, stage)).toBe("To do");
    expect(itemText({ ...rec("a", {}), title: null }, text)).toBe("");
  });
});

describe("hasMoreThanText", () => {
  it("ignores empty values", () => {
    expect(hasMoreThanText(rec("a", { text: "a", links: [], note: "" }), text)).toBe(false);
    expect(hasMoreThanText(rec("a", { text: "a", done: false }), text)).toBe(true);
  });
});

describe("the cached list", () => {
  it("inserts after an item, first, or last", () => {
    expect(ids(insertItems(list("a", "b"), [rec("x"), rec("y")], "a"))).toBe("axyb");
    expect(ids(insertItems(list("a", "b"), [rec("x")], null))).toBe("xab");
    expect(ids(insertItems(list("a", "b"), [rec("x")], undefined))).toBe("abx");
    expect(insertItems(list("a"), [rec("x")], null).total).toBe(2);
  });
  it("moves and removes", () => {
    expect(ids(moveItem(list("a", "b", "c"), "a", "c"))).toBe("bca");
    expect(ids(moveItem(list("a", "b", "c"), "c", null))).toBe("cab");
    expect(ids(moveItem(list("a", "b"), "a", "a"))).toBe("ab");
    expect(removeItem(list("a", "b"), "a")).toMatchObject({ total: 1, items: [{ id: "b" }] });
    expect(removeItem(list("a"), "gone").total).toBe(1);
  });
  it("drops an item into the place it's dropped on, from either side", () => {
    const order = ["a", "b", "c", "d"];
    const drop = (id: string, over: string) =>
      ids(moveItem(list(...order), id, afterForDrop(order, id, over)));
    expect(drop("a", "c")).toBe("bcad");
    expect(drop("d", "b")).toBe("adbc");
    expect(drop("c", "a")).toBe("cabd");
    expect(drop("a", "d")).toBe("bcda");
  });
});
