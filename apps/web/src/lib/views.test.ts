import type { RecordItem, View } from "@scrapbook/contract";
import type { FieldDef } from "@scrapbook/fields/defs";
import type { ViewConfig } from "@scrapbook/fields/views";
import { describe, expect, it } from "vite-plus/test";

import {
  LIST_VIEW,
  addDays,
  applyRanks,
  asDateOnly,
  boardColumns,
  calendarEvents,
  cardFields,
  columnId,
  columnKey,
  kindUnavailableReason,
  mapPoints,
  moveView,
  parseViewParam,
  patchRecordData,
  pictureUrl,
  pointBounds,
  rankedOrderAfterDrop,
  rescheduleData,
  sanitizeConfig,
  shownFields,
  splitRanked,
  toDateOnly,
  viewRecordsInput,
} from "./views";

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

function rec(title: string, data: Record<string, unknown> = {}): RecordItem {
  return {
    id: uuid(),
    typeId: null,
    title,
    data,
    valid: true,
    issues: [],
    relations: {},
    externalRefs: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

const fields: FieldDef[] = [
  { id: "f1", key: "name", name: "Name", kind: "text", options: {} },
  { id: "f2", key: "stage", name: "Stage", kind: "status", options: { choices: [] } },
  { id: "f3", key: "secret", name: "Secret", kind: "text", options: {}, hidden: true },
  { id: "f4", key: "when", name: "When", kind: "date", options: {} },
];

describe("parseViewParam", () => {
  it("accepts ids and the table", () => {
    expect(parseViewParam("table")).toBe("table");
    expect(parseViewParam("00000000-0000-4000-8000-000000000001")).toBe(
      "00000000-0000-4000-8000-000000000001",
    );
    expect(parseViewParam("nope")).toBeUndefined();
    expect(parseViewParam(3)).toBeUndefined();
  });
});

describe("viewRecordsInput", () => {
  const type = { id: "t", fields };
  it("maps sort and filters to field keys", () => {
    const config: ViewConfig = {
      sort: { field: "f4", dir: "asc" },
      filters: [{ field: "f4", op: "gte", value: "today" }],
    };
    expect(viewRecordsInput(type, { kind: "board", config })).toEqual({
      typeId: "t",
      filters: [{ field: "when", op: "gte", value: "today" }],
      sort: "when",
      dir: "asc",
      limit: 500,
      offset: 0,
    });
  });
  it("pages tables, lists and galleries; the rest load everything", () => {
    const sort = { sort: "_title", dir: "desc" } as const;
    expect(viewRecordsInput(type, { kind: "table", config: {} }, { sort, page: 2 })).toEqual({
      typeId: "t",
      ...sort,
      limit: 50,
      offset: 100,
    });
    expect(viewRecordsInput(type, { kind: "map", config: {} }, { page: 2 }).offset).toBe(0);
    // A list's pages are as long as they can be.
    expect(viewRecordsInput(type, LIST_VIEW, { page: 1 })).toEqual({
      typeId: "t",
      sort: "_position",
      dir: "asc",
      limit: 500,
      offset: 500,
    });
  });
});

describe("shownFields", () => {
  it("follows the configured order and skips missing fields", () => {
    expect(shownFields({ fields: ["f4", "gone", "f1"] }, fields).map((f) => f.id)).toEqual([
      "f4",
      "f1",
    ]);
  });
  it("defaults to visible fields minus exclusions, capped", () => {
    expect(shownFields({}, fields, { exclude: ["f1"], fallbackMax: 1 }).map((f) => f.id)).toEqual([
      "f2",
    ]);
  });
});

describe("cardFields", () => {
  it("leaves the title field out of the default lines", () => {
    const type = { fields, settings: { titleField: "name" } };
    expect(cardFields(type, {}, 5).map((f) => f.id)).toEqual(["f2", "f4"]);
    expect(cardFields(type, {}, 5, ["f2"]).map((f) => f.id)).toEqual(["f4"]);
    expect(cardFields(type, { fields: ["f1"] }, 5).map((f) => f.id)).toEqual(["f1"]);
  });
});

describe("boardColumns", () => {
  const choices = [
    { key: "todo", label: "To do", color: "#f00" },
    { key: "done", label: "Done" },
  ];
  it("groups by choice in order, with unknown values and None last", () => {
    const a = rec("a", { stage: "done" });
    const b = rec("b", { stage: "gone" });
    const c = rec("c");
    const cols = boardColumns(choices, "stage", [a, b, c]);
    expect(cols.map((col) => [col.key, col.records.map((r) => r.title)])).toEqual([
      ["todo", []],
      ["done", ["a"]],
      ["gone", ["b"]],
      [null, ["c"]],
    ]);
    expect(cols[0]!.color).toBe("#f00");
    expect(cols[2]!.unknown).toBe(true);
  });
  it("hides empty columns on request", () => {
    const cols = boardColumns(choices, "stage", [rec("a", { stage: "todo" })], true);
    expect(cols.map((c) => c.key)).toEqual(["todo"]);
  });
  it("round-trips the None column id", () => {
    expect(columnKey(columnId(null))).toBeNull();
    expect(columnKey(columnId("todo"))).toBe("todo");
  });
});

describe("patchRecordData", () => {
  it("sets and removes keys on one record", () => {
    const a = rec("a", { stage: "todo", x: 1 });
    const b = rec("b", { stage: "todo" });
    const out = patchRecordData({ items: [a, b], total: 2 }, a.id, { stage: "done", x: null });
    expect(out.items[0]!.data).toEqual({ stage: "done" });
    expect(out.items[1]).toBe(b);
    expect(a.data.stage).toBe("todo");
  });
});

describe("ranked", () => {
  it("splits ranked (ascending) from unranked", () => {
    const a = rec("a", { r: 2 });
    const b = rec("b", { r: 1 });
    const c = rec("c");
    const d = rec("d", { r: "x" });
    const { ranked, unranked } = splitRanked([a, b, c, d], "r");
    expect(ranked.map((r) => r.title)).toEqual(["b", "a"]);
    expect(unranked.map((r) => r.title)).toEqual(["c", "d"]);
  });
  it("moves within the ranked list or brings one in from Unranked", () => {
    expect(rankedOrderAfterDrop(["a", "b", "c"], "c", 0)).toEqual(["c", "a", "b"]);
    expect(rankedOrderAfterDrop(["a", "b"], "z", 1)).toEqual(["a", "z", "b"]);
    expect(rankedOrderAfterDrop(["a", "b"], "z", 9)).toEqual(["a", "b", "z"]);
  });
  it("applies ranks 1…n optimistically", () => {
    const a = rec("a", { r: 1 });
    const b = rec("b");
    const out = applyRanks({ items: [a, b], total: 2 }, "r", [b.id, a.id]);
    expect(out.items.map((r) => r.data.r)).toEqual([2, 1]);
  });
});

describe("calendar", () => {
  it("reads date values", () => {
    expect(asDateOnly("2026-03-04")).toBe("2026-03-04");
    expect(asDateOnly(new Date(2026, 2, 4, 23, 30).toISOString())).toBe("2026-03-04");
    expect(asDateOnly("March")).toBeNull();
    expect(asDateOnly(null)).toBeNull();
  });
  it("adds days across month ends", () => {
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
  it("formats a local day", () => {
    expect(toDateOnly(new Date(2026, 0, 5))).toBe("2026-01-05");
  });
  it("builds all-day events with an exclusive end, counting undated records", () => {
    const a = rec("a", { d: "2026-05-01", e: "2026-05-03" });
    const b = rec("b", { d: "2026-05-02", e: "2026-05-01" });
    const c = rec("c");
    const { events, undated } = calendarEvents([a, b, c], "d", "e");
    expect(events).toEqual([
      { id: a.id, title: "a", start: "2026-05-01", end: "2026-05-04", allDay: true },
      { id: b.id, title: "b", start: "2026-05-02", allDay: true },
    ]);
    expect(undated).toBe(1);
  });
  it("makes timed events from date-times, and keeps their times when moved", () => {
    const start = new Date(2026, 4, 1, 18, 30);
    const end = new Date(2026, 4, 1, 20, 0);
    const a = rec("a", { d: start.toISOString(), e: end.toISOString() });
    expect(calendarEvents([a], "d", "e").events).toEqual([
      {
        id: a.id,
        title: "a",
        start: start.toISOString(),
        end: end.toISOString(),
        allDay: false,
      },
    ]);
    expect(rescheduleData(a, "d", "2026-05-03", "e")).toEqual({
      d: new Date(2026, 4, 3, 18, 30).toISOString(),
      e: new Date(2026, 4, 3, 20, 0).toISOString(),
    });
  });
  it("keeps a span's length when rescheduling", () => {
    const a = rec("a", { d: "2026-05-01", e: "2026-05-03" });
    expect(rescheduleData(a, "d", "2026-05-10", "e")).toEqual({
      d: "2026-05-10",
      e: "2026-05-12",
    });
    expect(rescheduleData(rec("b", { d: "2026-05-01" }), "d", "2026-05-02", "e")).toEqual({
      d: "2026-05-02",
    });
  });
});

describe("map", () => {
  it("collects valid points and counts the rest", () => {
    const a = rec("a", { g: { lat: 51.5, lng: -0.1, label: "Here" } });
    const b = rec("b", { g: { lat: 200, lng: 0 } });
    const c = rec("c", { g: "51, 0" });
    const { points, missing } = mapPoints([a, b, c], "g");
    expect(points.map((p) => p.point)).toEqual([{ lat: 51.5, lng: -0.1, label: "Here" }]);
    expect(missing).toBe(2);
  });
  it("bounds points", () => {
    expect(pointBounds([])).toBeNull();
    expect(
      pointBounds([
        { lat: 1, lng: 5 },
        { lat: -2, lng: 3 },
      ]),
    ).toEqual([
      [3, -2],
      [5, 1],
    ]);
  });
});

describe("pictureUrl", () => {
  it("only returns loadable URLs", () => {
    expect(pictureUrl(rec("a", { p: "https://x.test/a.jpg" }), "p")).toBe("https://x.test/a.jpg");
    expect(pictureUrl(rec("a", { p: "x" }), "p")).toBeNull();
    expect(pictureUrl(rec("a", { p: "https://x" }), undefined)).toBeNull();
  });
});

describe("moveView", () => {
  const views = ["a", "b", "c"].map((id) => ({ id }) as View);
  it("moves a tab and clamps at the ends", () => {
    expect(moveView(views, "b", -1)).toEqual(["b", "a", "c"]);
    expect(moveView(views, "c", 1)).toEqual(["a", "b", "c"]);
    expect(moveView(views, "a", 2)).toEqual(["b", "c", "a"]);
  });
});

describe("editor helpers", () => {
  it("says which field a kind needs", () => {
    expect(kindUnavailableReason("board", fields)).toBeNull();
    expect(kindUnavailableReason("map", fields)).toBe("needs a Location field");
    expect(kindUnavailableReason("board", [fields[0]!])).toBe("needs a Status or Select field");
    expect(kindUnavailableReason("table", [])).toBeNull();
  });
  it("drops dangling references", () => {
    expect(
      sanitizeConfig(
        "calendar",
        {
          date: "f1",
          endDate: "f4",
          fields: ["f1", "gone"],
          sort: { field: "gone", dir: "asc" },
        },
        fields,
      ),
    ).toEqual({ endDate: "f4", fields: ["f1"] });
    expect(
      sanitizeConfig(
        "table",
        {
          filters: [
            { field: "gone", op: "empty" },
            { field: "f4", op: "near" },
            { field: "f4", op: "empty" },
          ],
        },
        fields,
      ),
    ).toEqual({ filters: [{ field: "f4", op: "empty" }] });
    expect(sanitizeConfig("table", { sort: { field: "_title", dir: "asc" } }, fields)).toEqual({
      sort: { field: "_title", dir: "asc" },
    });
  });
});
