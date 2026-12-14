import type { InboxHealth } from "@scrapbook/contract";
import type { FieldDef } from "@scrapbook/fields/defs";
import { describe, expect, it } from "vite-plus/test";

import {
  dataPath,
  defaultTileName,
  draftFromTile,
  draftProblem,
  inboxDecisionsLabel,
  moveTile,
  starterTiles,
  tileFromDraft,
  totalLabel,
} from "./dashboard";

const TYPE_A = "00000000-0000-4000-8000-00000000000a";
const TYPE_B = "00000000-0000-4000-8000-00000000000b";

const taskFields: FieldDef[] = [
  { id: "f1", key: "title", name: "Title", kind: "text", options: {} },
  { id: "f2", key: "due", name: "Due", kind: "date", options: {} },
  { id: "f3", key: "later", name: "Later", kind: "date", options: {} },
];

describe("starterTiles", () => {
  it("offers the inbox, recently added per type and due-today for date types", () => {
    const starters = starterTiles([
      { id: TYPE_A, name: "Tasks", fields: taskFields },
      { id: TYPE_B, name: "Places", fields: [taskFields[0]!] },
    ]);
    expect(starters.map((s) => s.id)).toEqual([
      "inbox",
      `recent:${TYPE_A}`,
      `due:${TYPE_A}:due`,
      `recent:${TYPE_B}`,
    ]);
    expect(starters[0]!.tile).toEqual({ name: "Inbox", kind: "inbox", config: { days: 7 } });
    expect(starters[1]!.tile.config).toEqual({
      typeId: TYPE_A,
      sort: { field: "_createdAt", dir: "desc" },
      limit: 5,
    });
    const due = starters[2]!.tile;
    expect(due.kind).toBe("records");
    expect(due.config.filter).toBe("record.data.due <= today");
    expect(due.config.sort).toEqual({ field: "due", dir: "asc" });
  });

  it("offers only the inbox without types", () => {
    expect(starterTiles([]).map((s) => s.id)).toEqual(["inbox"]);
  });
});

describe("dataPath", () => {
  it("quotes keys JSONata can't read bare", () => {
    expect(dataPath("due_on")).toBe("record.data.due_on");
    expect(dataPath("2nd")).toBe("record.data.`2nd`");
  });
});

describe("drafts", () => {
  it("round-trips a records tile", () => {
    const tile = {
      name: "Open",
      kind: "records" as const,
      config: {
        typeId: TYPE_A,
        filter: "record.data.done != true",
        sort: { field: "due", dir: "asc" as const },
        limit: 5,
        template: "record.data.due",
      },
    };
    expect(tileFromDraft(draftFromTile(tile))).toEqual(tile);
  });

  it("drops config that doesn't apply to the kind", () => {
    const d = {
      ...draftFromTile(),
      name: " Count ",
      kind: "count" as const,
      typeId: TYPE_A,
      template: "x",
      limit: "5",
      days: "3",
      filter: "  ",
    };
    expect(tileFromDraft(d)).toEqual({ name: "Count", kind: "count", config: { typeId: TYPE_A } });
    expect(tileFromDraft({ ...d, kind: "inbox" })).toEqual({
      name: "Count",
      kind: "inbox",
      config: { days: 3 },
    });
  });

  it("clamps numbers and ignores junk", () => {
    const d = { ...draftFromTile(), typeId: TYPE_A, limit: "500" };
    expect(tileFromDraft(d).config.limit).toBe(50);
    expect(tileFromDraft({ ...d, limit: "abc" }).config.limit).toBeUndefined();
    expect(tileFromDraft({ ...d, kind: "inbox", days: "0" }).config).toEqual({ days: 1 });
  });

  it("needs a type unless it's an inbox tile", () => {
    expect(draftProblem(draftFromTile())).toBe("Pick a type");
    expect(draftProblem({ ...draftFromTile(), kind: "inbox" })).toBeNull();
    expect(draftProblem({ ...draftFromTile(), typeId: TYPE_A })).toBeNull();
  });
});

describe("labels", () => {
  it("names tiles by kind and type", () => {
    expect(defaultTileName("inbox")).toBe("Inbox");
    expect(defaultTileName("records", "Tasks")).toBe("Tasks");
    expect(defaultTileName("count", "Tasks")).toBe("Tasks count");
    expect(defaultTileName("count")).toBe("Count");
  });

  it("says when a total is a floor", () => {
    expect(totalLabel(3)).toBe("3 total");
    expect(totalLabel(2000, true)).toBe("at least 2000 total");
  });

  it("summarizes inbox decisions", () => {
    const h: InboxHealth = {
      untriaged: 1,
      pending: 0,
      failed: 0,
      days: 7,
      byRule: 4,
      byModel: 2,
      byHand: 1,
    };
    expect(inboxDecisionsLabel(h)).toBe("last 7 days: by rule 4 · model 2 · by hand 1");
    expect(inboxDecisionsLabel({ ...h, days: 1 })).toMatch(/^last day:/);
  });
});

describe("moveTile", () => {
  it("moves within bounds", () => {
    expect(moveTile(["a", "b", "c"], "a", 1)).toEqual(["b", "a", "c"]);
    expect(moveTile(["a", "b", "c"], "c", -1)).toEqual(["a", "c", "b"]);
    expect(moveTile(["a", "b"], "a", -1)).toEqual(["a", "b"]);
    expect(moveTile(["a", "b"], "z", 1)).toEqual(["a", "b"]);
  });
});
