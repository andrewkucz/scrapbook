/**
 * Field-kind modules (ADR 0004). One entry per kind: JSON Schema fragment, normalisation,
 * text converters (used for kind changes) and the SQL projection for per-type views.
 * Widgets live in the apps (web: apps/web/src/fields, iOS: apps/mobile/fields).
 */
import { normalizeDateTime, parseDateTime } from "./datetime";
import type { FieldDef, FieldDefOfKind, FieldKindName } from "./defs";
import { UNIT_SECONDS, parseDuration } from "./duration";
import { asFileValue, isFileId } from "./file";
import { parseMoney } from "./money";

export type JSONSchema = Record<string, unknown>;

export type Parsed = { ok: true; value: unknown } | { ok: false; error: string };

export interface FieldKind<K extends FieldKindName> {
  kind: K;
  /** JSON Schema (2020-12) fragment for one value of this kind. */
  schema(field: FieldDefOfKind<K>): JSONSchema;
  /** Cheap, lossless clean-up before validation (trim, numeric strings → numbers…). */
  normalize(value: unknown, field: FieldDefOfKind<K>): unknown;
  /** Plain-text rendering, the pivot for converting between kinds. */
  toText(value: unknown, field: FieldDefOfKind<K>): string | null;
  /** Parses text into a value of this kind. */
  fromText(text: string, field: FieldDefOfKind<K>): Parsed;
  /**
   * SQL expression for the per-type view column. `data` is the record's JSONB expression,
   * `key` a SQL string literal of the field key, `id` the record id expression.
   */
  sql(ctx: { data: string; key: string; id: string }, field: FieldDefOfKind<K>): string;
}

const ok = (value: unknown): Parsed => ({ ok: true, value });
const fail = (error: string): Parsed => ({ ok: false, error });

const trimString = (v: unknown) => (typeof v === "string" ? v.trim() : v);
const textOf = (v: unknown): string | null =>
  v === undefined || v === null
    ? null
    : typeof v === "string"
      ? v
      : typeof v === "number" || typeof v === "boolean"
        ? String(v)
        : JSON.stringify(v);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function parseDate(text: string): string | null {
  const t = text.trim();
  if (ISO_DATE.test(t)) {
    const d = new Date(`${t}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t ? t : null;
  }
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString().slice(0, 10);
}

function isHttpUrl(text: string): boolean {
  try {
    const u = new URL(text);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function toNumber(v: unknown): unknown {
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return v;
}

function matchChoice(field: ChoiceField, text: string): string | null {
  const t = text.trim().toLowerCase();
  const c = choicesOf(field).find((c) => c.key.toLowerCase() === t || c.label.toLowerCase() === t);
  return c?.key ?? null;
}

const stringKind = <K extends "text" | "longText">(kind: K): FieldKind<K> => ({
  kind,
  schema: (f) => {
    const { maxLength } = (f as FieldDef).options as { maxLength?: number };
    return { type: "string", ...(maxLength ? { maxLength } : {}) };
  },
  normalize: (v) => (typeof v === "number" ? String(v) : kind === "text" ? trimString(v) : v),
  toText: textOf,
  fromText: (t) => ok(t),
  sql: ({ data, key }) => `${data}->>${key}`,
});

const choiceSql = ({ data, key }: { data: string; key: string }) => `${data}->>${key}`;

export const numberSql = ({ data, key }: { data: string; key: string }) =>
  `case when jsonb_typeof(${data}->${key}) = 'number' then (${data}->>${key})::numeric end`;

type ChoiceField = FieldDefOfKind<"select" | "multiSelect" | "status">;
const choicesOf = (f: unknown) => (f as ChoiceField).options.choices;

const choiceKind = <K extends "select" | "status">(kind: K): FieldKind<K> => ({
  kind,
  schema: (f) =>
    choicesOf(f).length
      ? { type: "string", enum: choicesOf(f).map((c) => c.key) }
      : { type: "string" },
  normalize: trimString,
  toText: (v, f) =>
    typeof v === "string" ? (choicesOf(f).find((c) => c.key === v)?.label ?? v) : textOf(v),
  fromText: (t, f) => {
    const key = matchChoice(f as ChoiceField, t);
    return key ? ok(key) : fail(`"${t}" is not one of the choices`);
  },
  sql: choiceSql,
});

export const fieldKinds: { [K in FieldKindName]: FieldKind<K> } = {
  text: stringKind("text"),
  longText: stringKind("longText"),

  number: {
    kind: "number",
    schema: (f) => ({
      type: f.options.integer ? "integer" : "number",
      ...(f.options.min !== undefined ? { minimum: f.options.min } : {}),
      ...(f.options.max !== undefined ? { maximum: f.options.max } : {}),
    }),
    normalize: toNumber,
    toText: textOf,
    fromText: (t, f) => {
      const cleaned = t.trim().replace(/,/g, "");
      const n = Number(cleaned);
      if (cleaned === "" || !Number.isFinite(n)) return fail(`"${t}" is not a number`);
      if (f.options.integer && !Number.isInteger(n)) return fail(`${n} is not a whole number`);
      return ok(n);
    },
    sql: numberSql,
  },

  money: {
    kind: "money",
    schema: (f) => ({ type: "number", description: `Amount in ${f.options.currency}` }),
    normalize: (v, f) => {
      if (typeof v !== "string") return v;
      const parsed = parseMoney(v, f.options.currency);
      return parsed.ok ? parsed.value : v;
    },
    toText: textOf,
    fromText: (t, f) => parseMoney(t, f.options.currency),
    sql: numberSql,
  },

  duration: {
    kind: "duration",
    schema: (f) => ({
      type: "number",
      minimum: 0,
      description: `A length of time in ${f.options.unit}`,
    }),
    normalize: (v, f) => (typeof v === "string" ? (parseDuration(v, f.options.unit) ?? v) : v),
    toText: textOf,
    fromText: (t, f) => {
      const n = parseDuration(t, f.options.unit);
      return n === null ? fail(`"${t}" is not a duration`) : ok(n);
    },
    sql: (ctx, f) =>
      `make_interval(secs => (${numberSql(ctx)} * ${UNIT_SECONDS[f.options.unit]})::double precision)`,
  },

  rating: {
    kind: "rating",
    schema: (f) => ({ type: "number", minimum: 0, maximum: f.options.max }),
    normalize: toNumber,
    toText: textOf,
    fromText: (t, f) => {
      const n = Number(t.trim());
      if (t.trim() === "" || !Number.isFinite(n)) return fail(`"${t}" is not a number`);
      if (n < 0 || n > f.options.max) return fail(`${n} is outside 0–${f.options.max}`);
      return ok(n);
    },
    sql: numberSql,
  },

  date: {
    kind: "date",
    schema: () => ({ type: "string", format: "date" }),
    normalize: (v) => {
      if (typeof v !== "string") return v;
      const t = v.trim();
      // Full ISO timestamps → their date part; anything else is left for validation to flag.
      return /^\d{4}-\d{2}-\d{2}T/.test(t) ? t.slice(0, 10) : t;
    },
    toText: textOf,
    fromText: (t) => {
      const d = parseDate(t);
      return d ? ok(d) : fail(`"${t}" is not a date`);
    },
    sql: ({ data, key }) => `sb_try_date(${data}->>${key})`,
  },

  datetime: {
    kind: "datetime",
    schema: () => ({ type: "string", format: "date-time" }),
    // One fixed UTC format, so values also sort and compare correctly as text.
    normalize: (v, f) =>
      typeof v === "string" ? (normalizeDateTime(v, f.options.timeZone) ?? v) : v,
    toText: textOf,
    fromText: (t, f) => {
      const d = parseDateTime(t, f.options.timeZone);
      return d ? ok(d) : fail(`"${t}" is not a date and time`);
    },
    sql: ({ data, key }) => `sb_try_timestamptz(${data}->>${key})`,
  },

  url: {
    kind: "url",
    schema: () => ({ type: "string", format: "uri" }),
    normalize: trimString,
    toText: textOf,
    fromText: (t) => (isHttpUrl(t.trim()) ? ok(t.trim()) : fail(`"${t}" is not a URL`)),
    sql: ({ data, key }) => `${data}->>${key}`,
  },

  select: choiceKind("select"),
  status: choiceKind("status"),

  multiSelect: {
    kind: "multiSelect",
    schema: (f) => ({
      type: "array",
      uniqueItems: true,
      items: f.options.choices.length
        ? { type: "string", enum: f.options.choices.map((c) => c.key) }
        : { type: "string" },
    }),
    normalize: (v) => (typeof v === "string" ? (v.trim() ? [v.trim()] : []) : v),
    toText: (v, f) =>
      Array.isArray(v)
        ? v
            .map((k) =>
              typeof k === "string"
                ? (f.options.choices.find((c) => c.key === k)?.label ?? k)
                : textOf(k),
            )
            .join(", ")
        : textOf(v),
    fromText: (t, f) => {
      const parts = t
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
      const keys: string[] = [];
      for (const p of parts) {
        const key = matchChoice(f, p);
        if (!key) return fail(`"${p}" is not one of the choices`);
        if (!keys.includes(key)) keys.push(key);
      }
      return ok(keys);
    },
    sql: ({ data, key }) =>
      `case when jsonb_typeof(${data}->${key}) = 'array' then array(select jsonb_array_elements_text(${data}->${key})) end`,
  },

  relation: {
    kind: "relation",
    schema: (f) => ({
      type: "array",
      items: { type: "string", format: "uuid" },
      uniqueItems: true,
      ...(f.options.multiple ? {} : { maxItems: 1 }),
    }),
    normalize: (v) => (typeof v === "string" ? (v ? [v] : []) : v),
    toText: () => null,
    fromText: () => fail("Text can't be converted to a relation"),
    sql: ({ key, id }) =>
      `array(select l.to_id from links l where l.from_id = ${id} and l.field_key = ${key} order by l.position)`,
  },

  externalRef: {
    kind: "externalRef",
    schema: (f) => ({
      type: "object",
      required: ["provider", "id"],
      properties: {
        provider: f.options.provider
          ? { type: "string", const: f.options.provider }
          : { type: "string", minLength: 1 },
        id: { type: "string", minLength: 1 },
        url: { type: "string", format: "uri" },
      },
    }),
    normalize: (v, f) => {
      if (typeof v === "string" && v.trim()) {
        return f.options.provider ? { provider: f.options.provider, id: v.trim() } : v;
      }
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const o = v as Record<string, unknown>;
        const out: Record<string, unknown> = { ...o };
        if (out.provider === undefined && f.options.provider) out.provider = f.options.provider;
        if (typeof out.id === "number") out.id = String(out.id);
        if (out.url === "" || out.url === null) delete out.url;
        return out;
      }
      return v;
    },
    toText: (v) =>
      v && typeof v === "object" && "id" in v ? textOf((v as { id: unknown }).id) : textOf(v),
    fromText: (t, f) =>
      t.trim() ? ok({ provider: f.options.provider ?? "custom", id: t.trim() }) : fail("Empty id"),
    sql: ({ data, key }) => `${data}->${key}`,
  },

  image: {
    kind: "image",
    schema: () => ({ type: "string", format: "uri" }),
    normalize: trimString,
    toText: textOf,
    fromText: (t) => (isHttpUrl(t.trim()) ? ok(t.trim()) : fail(`"${t}" is not an image URL`)),
    sql: ({ data, key }) => `${data}->>${key}`,
  },

  file: {
    kind: "file",
    schema: () => ({
      type: "object",
      description: "An uploaded file: upload it first, then send its id",
      required: ["id"],
      properties: {
        id: { type: "string", format: "uuid" },
        name: { type: "string" },
        contentType: { type: "string" },
        size: { type: "integer" },
      },
    }),
    // A bare id is enough; saving fills in the rest from the upload.
    normalize: (v) => (isFileId(v) ? { id: v } : v),
    toText: (v) => asFileValue(v)?.name ?? textOf(v),
    fromText: (t) => (isFileId(t.trim()) ? ok({ id: t.trim() }) : fail(`"${t}" is not a file`)),
    sql: ({ data, key }) =>
      `case when jsonb_typeof(${data}->${key}) = 'object' then ${data}->${key} end`,
  },

  geo: {
    kind: "geo",
    schema: () => ({
      type: "object",
      required: ["lat", "lng"],
      properties: {
        lat: { type: "number", minimum: -90, maximum: 90 },
        lng: { type: "number", minimum: -180, maximum: 180 },
        label: { type: "string" },
      },
    }),
    normalize: (v) => {
      if (typeof v === "string") return parseGeoText(v) ?? v;
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const o = { ...(v as Record<string, unknown>) };
        // Common spellings from other systems.
        if (o.lat === undefined && o.latitude !== undefined) o.lat = o.latitude;
        if (o.lng === undefined) o.lng = o.lon ?? o.long ?? o.longitude;
        for (const k of ["latitude", "longitude", "lon", "long"]) delete o[k];
        o.lat = toNumber(o.lat);
        o.lng = toNumber(o.lng);
        if (o.lat === undefined) delete o.lat;
        if (o.lng === undefined) delete o.lng;
        if (o.label === "" || o.label === null) delete o.label;
        return o;
      }
      return v;
    },
    toText: (v) => {
      if (v && typeof v === "object" && "lat" in v && "lng" in v) {
        const { lat, lng } = v as { lat: unknown; lng: unknown };
        return `${textOf(lat)}, ${textOf(lng)}`;
      }
      return textOf(v);
    },
    fromText: (t) => {
      const p = parseGeoText(t);
      return p ? ok(p) : fail(`"${t}" is not a location (expected "lat, lng")`);
    },
    sql: ({ data, key }) =>
      `case when jsonb_typeof(${data}->${key}) = 'object' then ${data}->${key} end`,
  },

  rank: {
    kind: "rank",
    schema: () => ({ type: "number" }),
    normalize: toNumber,
    toText: textOf,
    fromText: (t) => {
      const n = Number(t.trim());
      return t.trim() !== "" && Number.isFinite(n) ? ok(n) : fail(`"${t}" is not a number`);
    },
    sql: numberSql,
  },
};

/** Parses "lat, lng" or a map link with `@lat,lng`, `q=lat,lng` or `ll=lat,lng`. */
export function parseGeoText(text: string): { lat: number; lng: number } | null {
  const t = text.trim();
  const m =
    /@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/.exec(t) ??
    /[?&](?:q|ll|query|center)=(-?\d+(?:\.\d+)?)(?:,|%2C)\s*(-?\d+(?:\.\d+)?)/i.exec(t) ??
    /^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/.exec(t);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

export function kindOf<K extends FieldKindName>(field: FieldDefOfKind<K>): FieldKind<K>;
export function kindOf(field: FieldDef): FieldKind<FieldKindName>;
export function kindOf(field: FieldDef) {
  return fieldKinds[field.kind] as FieldKind<FieldKindName>;
}
