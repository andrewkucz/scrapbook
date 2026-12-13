import { describe, expect, it } from "vite-plus/test";

import { convertValue } from "./convert";
import { type FieldDef, type FieldDefInput, fieldDefSchema, fieldListSchema, toKey } from "./defs";
import { typeViewSelect } from "./sql";
import { normalizeRecordData, recordJsonSchema, validateRecordData } from "./validate";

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
