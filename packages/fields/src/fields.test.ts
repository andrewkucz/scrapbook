import { describe, expect, it } from "vite-plus/test";

import { convertValue } from "./convert";
import { parseDateTime, toWallClock } from "./datetime";
import { type FieldDef, type FieldDefInput, fieldDefSchema, fieldListSchema, toKey } from "./defs";
import { durationText, parseDuration } from "./duration";
import { filterText, resolveFilter } from "./filters";
import { parseGeoText } from "./kinds";
import { formatMoney, parseMoney } from "./money";
import { typeViewSelect } from "./sql";
import { normalizeRecordData, recordJsonSchema, validateRecordData } from "./validate";
import { moveInOrder, viewIssues, viewSort } from "./views";

const f = (input: Omit<FieldDefInput, "id"> & { id?: string }): FieldDef =>
  fieldDefSchema.parse({ id: input.key, ...input });

const choices = (...labels: string[]) => ({
  choices: labels.map((label) => ({ key: toKey(label), label })),
});

const title = f({ key: "title", name: "Title", kind: "text", required: true });
const notes = f({ key: "notes", name: "Notes", kind: "longText" });
const year = f({
  key: "year",
  name: "Year",
  kind: "number",
  options: { integer: true, min: 1800 },
});
const score = f({ key: "score", name: "Score", kind: "rating" });
const seen = f({ key: "seen", name: "Seen", kind: "date" });
const link = f({ key: "link", name: "Link", kind: "url" });
const genre = f({
  key: "genre",
  name: "Genre",
  kind: "select",
  options: choices("Drama", "Comedy"),
});
const tags = f({
  key: "tags",
  name: "Tags",
  kind: "multiSelect",
  options: choices("Cosy", "Loud"),
});
const state = f({
  key: "state",
  name: "State",
  kind: "status",
  options: choices("Want", "Doing", "Done"),
});
const rel = f({
  key: "rel",
  name: "Related",
  kind: "relation",
  options: { targetTypeId: "01a26fe9-29b6-7aa0-b61f-d0aa327b2900" },
});
const ext = f({ key: "ext", name: "Ext", kind: "externalRef", options: { provider: "acme" } });
const pic = f({ key: "pic", name: "Picture", kind: "image" });
const ALL = [title, notes, year, score, seen, link, genre, tags, state, rel, ext, pic];

describe("field definitions", () => {
  it("fill per-kind option defaults", () => {
    expect(score.options).toEqual({ max: 5 });
    expect(f({ key: "s", name: "S", kind: "select" }).options).toEqual({ choices: [] });
    expect((rel.options as { multiple: boolean }).multiple).toBe(false);
  });

  it("reject duplicate keys and bad keys", () => {
    expect(fieldListSchema.safeParse([title, { ...notes, key: "title" }]).success).toBe(false);
    expect(
      fieldDefSchema.safeParse({ id: "x", key: "Bad Key", name: "x", kind: "text" }).success,
    ).toBe(false);
  });

  it("derive keys from labels", () => {
    expect(toKey("Want to go!")).toBe("want_to_go");
    expect(toKey("2024 list")).toBe("f_2024_list");
    expect(toKey("Café")).toBe("cafe");
    expect(toKey("!!!")).toBe("field");
  });
});

describe("JSON Schema fragments", () => {
  const schema = recordJsonSchema(ALL) as { properties: Record<string, Record<string, unknown>> };

  it("map each kind to a schema", () => {
    expect(schema.properties.year).toMatchObject({ type: "integer", minimum: 1800 });
    expect(schema.properties.score).toMatchObject({ type: "number", minimum: 0, maximum: 5 });
    expect(schema.properties.seen).toMatchObject({ type: "string", format: "date" });
    expect(schema.properties.genre).toMatchObject({ enum: ["drama", "comedy"] });
    expect(schema.properties.tags).toMatchObject({ type: "array", uniqueItems: true });
    expect(schema.properties.rel).toMatchObject({ type: "array", maxItems: 1 });
    expect(schema.properties.ext).toMatchObject({ required: ["provider", "id"] });
    expect(schema.properties.title).toMatchObject({ title: "Title", type: "string" });
  });
});

describe("validation", () => {
  const validate = (data: Record<string, unknown>) =>
    validateRecordData(ALL, normalizeRecordData(ALL, data));

  it("accepts a valid record, with unknown keys preserved", () => {
    const data = {
      title: "  A  ",
      notes: "x",
      year: "1999",
      score: 4.5,
      seen: "2024-05-01T10:00:00Z",
      link: "https://example.org/a",
      genre: "drama",
      tags: ["cosy"],
      state: "want",
      rel: ["01a26fe9-29b6-7aa0-b61f-d0aa327b2900"],
      ext: "42",
      pic: "https://example.org/a.jpg",
      extra: { anything: true },
    };
    const normalized = normalizeRecordData(ALL, data);
    expect(normalized).toMatchObject({
      title: "A",
      year: 1999,
      seen: "2024-05-01",
      ext: { provider: "acme", id: "42" },
      extra: { anything: true },
    });
    expect(validateRecordData(ALL, normalized)).toEqual([]);
  });

  it("flags missing required fields, treating empty strings as missing", () => {
    expect(validate({ title: "" })).toEqual([{ field: "title", message: "Title is required" }]);
  });

  it("flags bad values per field", () => {
    const issues = validate({
      title: "x",
      year: 1999.5,
      score: 9,
      seen: "not a date",
      link: "nope",
      genre: "horror",
      rel: ["a", "b"],
    });
    const fields = issues.map((i) => i.field).sort((x, y) => String(x).localeCompare(String(y)));
    expect(fields).toEqual(["genre", "link", "rel", "score", "seen", "year"]);
    expect(issues.find((i) => i.field === "genre")?.message).toBe(
      "Genre is not one of the choices",
    );
  });
});

describe("converters", () => {
  const to = (field: FieldDef, kind: FieldDef["kind"], options: object = {}) =>
    fieldDefSchema.parse({ ...field, kind, options });

  it("convert text to number, date, url and choices", () => {
    expect(convertValue("1,234", title, to(title, "number"))).toEqual({ ok: true, value: 1234 });
    expect(convertValue("May 1, 2024", title, to(title, "date"))).toEqual({
      ok: true,
      value: "2024-05-01",
    });
    expect(convertValue("Comedy", title, genre)).toEqual({ ok: true, value: "comedy" });
    expect(convertValue("cosy, Loud", title, tags)).toEqual({ ok: true, value: ["cosy", "loud"] });
  });

  it("flag values that don't convert", () => {
    expect(convertValue("abc", title, to(title, "number")).ok).toBe(false);
    expect(convertValue(7, year, score).ok).toBe(false);
    expect(convertValue("x", title, rel).ok).toBe(false);
  });

  it("render structured values as text", () => {
    expect(convertValue(["cosy", "loud"], tags, to(tags, "text"))).toEqual({
      ok: true,
      value: "Cosy, Loud",
    });
    expect(convertValue("want", state, to(state, "text"))).toEqual({ ok: true, value: "Want" });
    expect(convertValue({ provider: "acme", id: "42" }, ext, to(ext, "text"))).toEqual({
      ok: true,
      value: "42",
    });
  });

  it("move between choice kinds", () => {
    const stateAsSelect = to(state, "select", state.options);
    expect(convertValue("doing", state, stateAsSelect)).toEqual({ ok: true, value: "doing" });
    expect(convertValue("drama", genre, to(genre, "multiSelect", genre.options))).toEqual({
      ok: true,
      value: ["drama"],
    });
    expect(convertValue(["cosy"], tags, to(tags, "select", tags.options))).toEqual({
      ok: true,
      value: "cosy",
    });
    expect(convertValue(["cosy", "loud"], tags, to(tags, "select", tags.options)).ok).toBe(false);
  });

  it("treat empty values as converted", () => {
    expect(convertValue(undefined, title, to(title, "number"))).toEqual({
      ok: true,
      value: undefined,
    });
  });
});

describe("SQL view projection", () => {
  it("casts safely and reads relations from links", () => {
    const sql = typeViewSelect("01a26fe9-29b6-7aa0-b61f-d0aa327b2900", ALL);
    expect(sql).toContain(`r.data->>'title' as "title"`);
    expect(sql).toContain(`sb_try_date(r.data->>'seen') as "seen"`);
    expect(sql).toContain("jsonb_typeof(r.data->'year') = 'number'");
    expect(sql).toContain("from links l where l.from_id = r.id and l.field_key = 'rel'");
    expect(sql).toContain("r.type_id = '01a26fe9-29b6-7aa0-b61f-d0aa327b2900'");
  });

  it("refuses non-uuid type ids", () => {
    expect(() => typeViewSelect("1; drop table records", ALL)).toThrow();
  });
});

describe("money", () => {
  const price = f({ key: "price", name: "Price", kind: "money", options: { currency: "EUR" } });
  const text = f({ key: "price", name: "Price", kind: "text" });

  it("parses amounts as people write them", () => {
    const eur = (t: string) => {
      const r = parseMoney(t, "EUR");
      return r.ok ? r.value : null;
    };
    expect(eur("1,234.50")).toBe(1234.5);
    expect(eur("1.234,50 €")).toBe(1234.5);
    expect(eur("1.234.567")).toBe(1234567);
    expect(eur("12,5")).toBe(12.5);
    expect(eur("1,234")).toBe(1234);
    expect(eur("EUR 12")).toBe(12);
    expect(eur("(5.00)")).toBe(-5);
    expect(eur("-€5")).toBe(-5);
    expect(eur("")).toBeNull();
    expect(eur("1,2,3")).toBeNull();
    expect(eur("free")).toBeNull();
  });

  it("refuses another currency instead of relabelling it", () => {
    expect(parseMoney("£5", "EUR").ok).toBe(false);
    expect(parseMoney("5 USD", "EUR").ok).toBe(false);
    expect(parseMoney("$5", "CAD")).toEqual({ ok: true, value: 5 });
  });

  it("validates, normalizes, converts and formats", () => {
    expect(f({ key: "m", name: "M", kind: "money" }).options).toEqual({ currency: "USD" });
    expect(normalizeRecordData([price], { price: "€1,234.50" })).toEqual({ price: 1234.5 });
    expect(validateRecordData([price], { price: 1234.5 })).toEqual([]);
    expect(validateRecordData([price], { price: "£5" })).toHaveLength(1);
    expect(convertValue(12.5, price, text)).toEqual({ ok: true, value: "12.5" });
    expect(convertValue("12,50 €", text, price)).toEqual({ ok: true, value: 12.5 });
    expect(convertValue(12, f({ key: "n", name: "N", kind: "number" }), price)).toEqual({
      ok: true,
      value: 12,
    });
    expect(formatMoney(1234.5, "USD", "en-US")).toBe("$1,234.50");
  });
});

describe("datetime", () => {
  const zone = "America/New_York";
  const at = f({ key: "at", name: "At", kind: "datetime", options: { timeZone: zone } });
  const day = f({ key: "at", name: "At", kind: "date" });

  it("reads text in the field's zone unless it says its own", () => {
    expect(parseDateTime("2026-07-01 18:30", zone)).toBe("2026-07-01T22:30:00.000Z");
    expect(parseDateTime("2026-01-01T18:30:00", zone)).toBe("2026-01-01T23:30:00.000Z");
    expect(parseDateTime("2026-07-01T18:30:00+02:00", zone)).toBe("2026-07-01T16:30:00.000Z");
    expect(parseDateTime("2026-07-01T18:30:00Z", zone)).toBe("2026-07-01T18:30:00.000Z");
    expect(parseDateTime("Jul 1, 2026 6:30 PM", zone)).toBe("2026-07-01T22:30:00.000Z");
    expect(parseDateTime("2026-07-01", zone)).toBe("2026-07-01T04:00:00.000Z");
    expect(parseDateTime("2026-02-31 10:00", zone)).toBeNull();
    expect(parseDateTime("soon", zone)).toBeNull();
  });

  it("handles clock changes", () => {
    // 02:30 doesn't exist on 8 March 2026; 01:59 EST is followed by 03:00 EDT.
    expect(parseDateTime("2026-03-08 02:30", zone)).toBe("2026-03-08T07:30:00.000Z");
    expect(parseDateTime("2026-03-08 03:30", zone)).toBe("2026-03-08T07:30:00.000Z");
    expect(parseDateTime("2026-03-08 01:30", zone)).toBe("2026-03-08T06:30:00.000Z");
    expect(toWallClock("2026-07-01T22:30:00.000Z", zone)).toBe("2026-07-01T18:30");
  });

  it("normalizes, validates and converts by the field's day", () => {
    expect(fieldDefSchema.safeParse({ ...at, options: { timeZone: "Mars/Base" } }).success).toBe(
      false,
    );
    const data = normalizeRecordData([at], { at: "2026-07-01T23:30" });
    expect(data).toEqual({ at: "2026-07-02T03:30:00.000Z" });
    expect(validateRecordData([at], data)).toEqual([]);
    expect(validateRecordData([at], normalizeRecordData([at], { at: "Table 5" }))).toHaveLength(1);
    expect(convertValue(data.at, at, day)).toEqual({ ok: true, value: "2026-07-01" });
    expect(convertValue("2026-07-01", day, at)).toEqual({
      ok: true,
      value: "2026-07-01T04:00:00.000Z",
    });
  });
});

describe("duration", () => {
  const length = f({ key: "len", name: "Length", kind: "duration" });
  const number = f({ key: "len", name: "Length", kind: "number" });
  const min = (t: string) => parseDuration(t, "minutes");

  it("parses the ways people write it", () => {
    expect(min("90")).toBe(90);
    expect(min("1:30")).toBe(90);
    expect(min("1:30:30")).toBe(90.5);
    expect(min("1h 30m")).toBe(90);
    expect(min("1h30")).toBe(90);
    expect(min("1 hour and 30 minutes")).toBe(90);
    expect(min("1.5 hrs")).toBe(90);
    expect(min("PT1H30M")).toBe(90);
    expect(min("P1DT2H")).toBe(26 * 60);
    expect(parseDuration("2 days", "hours")).toBe(48);
  });

  it("refuses what it can't read", () => {
    for (const t of [
      "",
      "soon",
      "-5",
      "1:75",
      "30m 1h",
      "1h 2h",
      "5 apples",
      "P1M",
      "P2Y",
      "1 2",
    ]) {
      expect(min(t), t).toBeNull();
    }
  });

  it("prints values that parse back", () => {
    for (const [value, text] of [
      [90, "1h 30m"],
      [0, "0m"],
      [0.5, "30s"],
      [36 * 60, "36h"],
      [76 * 60, "3d 4h"],
    ] as const) {
      expect(durationText(value, "minutes")).toBe(text);
      expect(min(text)).toBe(value);
    }
    expect(durationText(4 / 3, "hours")).toBe("1h 20m");
  });

  it("validates, normalizes and converts in the field's unit", () => {
    expect(length.options).toEqual({ unit: "minutes" });
    expect(normalizeRecordData([length], { len: "1h 30m" })).toEqual({ len: 90 });
    expect(validateRecordData([length], { len: "long" })).toHaveLength(1);
    expect(validateRecordData([length], { len: -1 })).toHaveLength(1);
    expect(convertValue(90, number, length)).toEqual({ ok: true, value: 90 });
    expect(convertValue(90, length, number)).toEqual({ ok: true, value: 90 });
  });
});

describe("file", () => {
  const doc = f({ key: "doc", name: "Doc", kind: "file" });
  const text = f({ key: "doc", name: "Doc", kind: "text" });
  const id = "01a26fe9-29b6-7aa0-b61f-d0aa327b2900";
  const value = { id, name: "a.pdf", contentType: "application/pdf", size: 3 };

  it("takes an id, and never converts away from the file", () => {
    expect(normalizeRecordData([doc], { doc: id })).toEqual({ doc: { id } });
    expect(validateRecordData([doc], { doc: value })).toEqual([]);
    expect(validateRecordData([doc], { doc: "a.pdf" })).toHaveLength(1);
    expect(convertValue(value, doc, text).ok).toBe(false);
    expect(convertValue(id, text, doc)).toEqual({ ok: true, value: { id } });
  });
});

describe("geo and rank", () => {
  const geo = f({ key: "where", name: "Where", kind: "geo" });
  const rank = f({ key: "rank", name: "Rank", kind: "rank" });
  const text = f({ key: "note", name: "Note", kind: "text" });

  it("parses coordinates and map links", () => {
    expect(parseGeoText("51.5, -0.12")).toEqual({ lat: 51.5, lng: -0.12 });
    expect(parseGeoText("51.5 -0.12")).toEqual({ lat: 51.5, lng: -0.12 });
    expect(parseGeoText("https://maps.example/@48.85,2.35,12z")).toEqual({ lat: 48.85, lng: 2.35 });
    expect(parseGeoText("https://maps.example/?q=48.85%2C2.35")).toEqual({ lat: 48.85, lng: 2.35 });
    expect(parseGeoText("91, 0")).toBeNull();
    expect(parseGeoText("somewhere")).toBeNull();
  });

  it("validates, normalizes and converts", () => {
    const data = normalizeRecordData([geo, rank], { where: { lat: "1.5", lon: 2 }, rank: "3" });
    expect(data).toEqual({ where: { lat: 1.5, lng: 2 }, rank: 3 });
    expect(validateRecordData([geo, rank], data)).toEqual([]);
    expect(validateRecordData([geo], { where: { lat: 100, lng: 0 } })).toHaveLength(1);
    expect(convertValue({ lat: 1, lng: 2 }, geo, text)).toEqual({ ok: true, value: "1, 2" });
    expect(convertValue("1, 2", text, geo)).toEqual({ ok: true, value: { lat: 1, lng: 2 } });
    expect(convertValue(4, f({ key: "n", name: "N", kind: "number" }), rank)).toEqual({
      ok: true,
      value: 4,
    });
  });

  it("checks view bindings and maps sorts to keys", () => {
    expect(viewIssues("ranked", {}, [rank])).toEqual(['Pick a field for "Rank"']);
    expect(viewIssues("ranked", { rank: "note" }, [rank, text])).toEqual([
      `"Note" can't be used for "Rank"`,
    ]);
    expect(
      viewIssues("table", { fields: ["gone", "rank"], sort: { field: "x", dir: "asc" } }, [rank]),
    ).toEqual(["The sort field no longer exists", "1 shown field is gone"]);
    expect(viewSort({ sort: { field: "rank", dir: "asc" } }, [rank])).toEqual({
      sort: "rank",
      dir: "asc",
    });
    expect(viewSort({ sort: { field: "_title", dir: "desc" } }, [])).toEqual({
      sort: "_title",
      dir: "desc",
    });
    expect(moveInOrder(["a", "b", "c", "d"], "d", 1)).toEqual(["a", "d", "b", "c"]);
    expect(moveInOrder(["a", "b", "c"], "a", 9)).toEqual(["b", "c", "a"]);
  });
});

describe("filters", () => {
  const field = (kind: string, options = {}) =>
    ({ id: "f", key: "f", name: "F", kind, options }) as FieldDef;

  it("resolves relative days in the filter's zone", () => {
    const now = new Date("2026-03-01T02:00:00Z");
    const filter = {
      field: "f",
      op: "lt",
      value: "today+1",
      timeZone: "America/New_York",
    } as const;
    expect(resolveFilter(filter, field("date"), now)).toEqual({
      ok: true,
      test: { type: "compare", op: "lt", value: "2026-03-01", not: false },
    });
    // The day the clocks change in New York is 23 hours long.
    expect(
      resolveFilter(
        { field: "f", op: "eq", value: "2026-03-08" },
        field("datetime", { timeZone: "America/New_York" }),
        now,
      ),
    ).toEqual({
      ok: true,
      test: {
        type: "between",
        from: "2026-03-08T05:00:00.000Z",
        to: "2026-03-09T04:00:00.000Z",
        not: false,
      },
    });
  });

  it("puts filters in words", () => {
    const choices = [{ key: "a", label: "First" }];
    expect(filterText({ field: "f", op: "in", value: ["a"] }, field("status", { choices }))).toBe(
      "F is any of First",
    );
    expect(filterText({ field: "f", op: "gte", value: "today-1" }, field("date"))).toBe(
      "F is on or after 1 day ago",
    );
    expect(filterText({ field: "f", op: "notEmpty" }, field("number"))).toBe("F isn't empty");
  });
});
