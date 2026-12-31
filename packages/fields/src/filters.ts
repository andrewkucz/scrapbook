/**
 * Record filters (ADR 0041): which operators each field kind has, and what their values mean.
 * The editor, view checks and the API share this module; `packages/core/src/filters.ts` turns
 * a resolved filter into SQL. Client-safe.
 */
import { z } from "zod";

import { isTimeZone, normalizeDateTime, parseDateTime, toWallClock } from "./datetime";
import { type FieldDef, type FieldKindName, choiceLabel } from "./defs";
import { kindOf } from "./kinds";

export const FILTER_OPS = [
  "contains",
  "notContains",
  "eq",
  "ne",
  "lt",
  "lte",
  "gt",
  "gte",
  "in",
  "all",
  "notIn",
  "near",
  "empty",
  "notEmpty",
] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

/** `near`: within `km` of a point. */
const nearSchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  km: z.coerce.number().positive().max(20_100),
});

export const filterSchema = z.object({
  /** In the API a field key, in a saved view a field id; or `_title`, `_createdAt`, `_updatedAt`. */
  field: z.string().min(1).max(40),
  op: z.enum(FILTER_OPS),
  /** Absent for `empty` and `notEmpty`; a list for `in`, `all` and `notIn`. */
  value: z
    .union([z.string().max(500), z.number(), z.array(z.string().max(500)).max(100), nearSchema])
    .optional(),
  /** The zone days are in ("today", 2026-12-31). Default: the field's own, or UTC. */
  timeZone: z.string().max(60).refine(isTimeZone, "Unknown time zone").optional(),
});
export type Filter = z.infer<typeof filterSchema>;

/** Every filter must match. */
export const filtersSchema = z.array(filterSchema).max(20);

const TEXT: FilterOp[] = ["contains", "notContains", "eq", "ne"];
const NUMBER: FilterOp[] = ["eq", "ne", "lt", "lte", "gt", "gte"];
const CHOICE: FilterOp[] = ["in", "notIn"];
const MANY: FilterOp[] = ["in", "all", "notIn"];

const KIND_OPS: Record<FieldKindName, FilterOp[]> = {
  text: TEXT,
  longText: TEXT,
  url: TEXT,
  image: TEXT,
  file: ["contains", "notContains"],
  number: NUMBER,
  money: NUMBER,
  duration: NUMBER,
  rating: NUMBER,
  rank: NUMBER,
  date: NUMBER,
  datetime: NUMBER,
  select: CHOICE,
  status: CHOICE,
  multiSelect: MANY,
  relation: MANY,
  externalRef: ["eq", "ne"],
  geo: ["near"],
};

/** The operators a kind has; the first is the editor's default. */
export function filterOpsFor(kind: FieldKindName): FilterOp[] {
  return [...KIND_OPS[kind], "empty", "notEmpty"];
}

const OP_LABELS: Record<FilterOp, string> = {
  contains: "contains",
  notContains: "doesn't contain",
  eq: "is",
  ne: "isn't",
  lt: "is less than",
  lte: "is at most",
  gt: "is more than",
  gte: "is at least",
  in: "is any of",
  all: "has all of",
  notIn: "is none of",
  near: "is near",
  empty: "is empty",
  notEmpty: "isn't empty",
};
const DAY_LABELS: Partial<Record<FilterOp, string>> = {
  lt: "is before",
  lte: "is on or before",
  gt: "is after",
  gte: "is on or after",
};
const MANY_LABELS: Partial<Record<FilterOp, string>> = { in: "has any of", notIn: "has none of" };

export function filterOpLabel(kind: FieldKindName, op: FilterOp): string {
  const own =
    kind === "date" || kind === "datetime"
      ? DAY_LABELS
      : KIND_OPS[kind] === MANY
        ? MANY_LABELS
        : {};
  return own[op] ?? OP_LABELS[op];
}

export const filterTakesValue = (op: FilterOp) => op !== "empty" && op !== "notEmpty";

/** What every record has, described as fields so they filter like any other. */
export const SYSTEM_FILTER_FIELDS: FieldDef[] = [
  { id: "_title", key: "_title", name: "Title", kind: "text", options: {} },
  {
    id: "_createdAt",
    key: "_createdAt",
    name: "Created",
    kind: "datetime",
    options: { timeZone: "UTC" },
  },
  {
    id: "_updatedAt",
    key: "_updatedAt",
    name: "Last updated",
    kind: "datetime",
    options: { timeZone: "UTC" },
  },
];

/** The field a filter names, by key (API) or id (saved views). */
export function filterField(
  fields: FieldDef[],
  ref: string,
  by: "key" | "id",
): FieldDef | undefined {
  return SYSTEM_FILTER_FIELDS.find((f) => f.id === ref) ?? fields.find((f) => f[by] === ref);
}

const RELATIVE_DAY = /^today(?:([+-])(\d{1,4}))?$/;

/** "today+7" → 7, "today" → 0; null when the value isn't relative. */
export function relativeDays(value: unknown): number | null {
  const m = typeof value === "string" ? RELATIVE_DAY.exec(value.replace(/\s/g, "")) : null;
  return m ? (m[1] === "-" ? -1 : 1) * Number(m[2] ?? 0) + 0 : null;
}

export const relativeDay = (days: number) =>
  days === 0 ? "today" : `today${days < 0 ? "-" : "+"}${Math.abs(days)}`;

function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export type Comparison = "eq" | "lt" | "lte" | "gt" | "gte";

/** What a filter asks, with its value parsed. `not` also matches records without a value. */
export type FilterTest = { not?: boolean } & (
  | { type: "empty" }
  | { type: "contains"; text: string }
  | { type: "compare"; op: Comparison; value: string | number }
  /** An instant in [from, to): a whole day. */
  | { type: "between"; from: string; to: string }
  | { type: "in"; values: string[] }
  | { type: "all"; values: string[] }
  | { type: "near"; lat: number; lng: number; km: number }
);

export type ResolvedFilter =
  | { ok: true; test: FilterTest }
  /** A sentence for the person or agent who wrote the filter. */
  | { ok: false; error: string };

/** Checks a filter against its field and parses its value. */
export function resolveFilter(filter: Filter, field: FieldDef, now = new Date()): ResolvedFilter {
  const { op, value } = filter;
  const fail = (error: string): ResolvedFilter => ({
    ok: false,
    error: `"${field.name}": ${error}`,
  });
  const ops = filterOpsFor(field.kind);
  if (!ops.includes(op)) return fail(`can't filter with "${op}"; use ${ops.join(", ")}`);
  if (op === "empty") return { ok: true, test: { type: "empty" } };
  if (op === "notEmpty") return { ok: true, test: { type: "empty", not: true } };

  if (op === "near") {
    const near = nearSchema.safeParse(value);
    return near.success
      ? { ok: true, test: { type: "near", ...near.data } }
      : fail('"near" needs lat, lng and km');
  }

  if (op === "in" || op === "all" || op === "notIn") {
    const given = (Array.isArray(value) ? value : [value]).filter(
      (v) => v !== undefined && v !== "",
    );
    if (!given.length) return fail("pick at least one value");
    const values: string[] = [];
    for (const v of given) {
      if (typeof v === "object") return fail("takes a list of values");
      const one = listValue(field, String(v));
      if (!one.ok) return fail(one.error);
      values.push(one.value);
    }
    return {
      ok: true,
      test: op === "all" ? { type: "all", values } : { type: "in", values, not: op === "notIn" },
    };
  }

  if ((typeof value !== "string" && typeof value !== "number") || value === "") {
    return fail("needs a value");
  }
  if (op === "contains" || op === "notContains") {
    return { ok: true, test: { type: "contains", text: String(value), not: op === "notContains" } };
  }
  const not = op === "ne";
  const cmp: Comparison = op === "ne" ? "eq" : op;

  if (field.kind === "date" || field.kind === "datetime") {
    const zone =
      filter.timeZone ?? (field.kind === "datetime" ? field.options.timeZone : undefined) ?? "UTC";
    const days = relativeDays(value);
    const text =
      days === null
        ? String(value).trim()
        : addDays(toWallClock(now.toISOString(), zone)!.slice(0, 10), days);
    const instant = normalizeDateTime(text, zone);
    if (!instant) return fail(`"${value}" is not a date; use 2026-12-31, today or today+7`);
    if (field.kind === "date") {
      return { ok: true, test: { type: "compare", op: cmp, value: text.slice(0, 10), not } };
    }
    if (text.length > 10)
      return { ok: true, test: { type: "compare", op: cmp, value: instant, not } };
    // A day against a moment: compare with where that day starts or ends.
    const end = parseDateTime(addDays(text, 1), zone)!;
    if (cmp === "eq") return { ok: true, test: { type: "between", from: instant, to: end, not } };
    return {
      ok: true,
      test:
        cmp === "lt" || cmp === "gte"
          ? { type: "compare", op: cmp, value: instant }
          : { type: "compare", op: cmp === "lte" ? "lt" : "gte", value: end },
    };
  }

  if (KIND_OPS[field.kind] === NUMBER && typeof value === "string") {
    const parsed = kindOf(field).fromText(value, field);
    if (!parsed.ok) return fail(parsed.error);
    return { ok: true, test: { type: "compare", op: cmp, value: parsed.value as number, not } };
  }
  return { ok: true, test: { type: "compare", op: cmp, value, not } };
}

/** "Status is any of Done, Dropped": a filter in words. */
export function filterText(filter: Filter, field: FieldDef): string {
  const { op, value } = filter;
  const start = `${field.name} ${filterOpLabel(field.kind, op)}`;
  if (!filterTakesValue(op) || value === undefined) return start;
  const days = relativeDays(value);
  if (days !== null && (field.kind === "date" || field.kind === "datetime")) {
    const n = Math.abs(days);
    const unit = n === 1 ? "day" : "days";
    return `${start} ${days === 0 ? "today" : days < 0 ? `${n} ${unit} ago` : `${n} ${unit} from today`}`;
  }
  if (typeof value === "object" && !Array.isArray(value)) {
    return `${field.name} is within ${value.km} km of ${value.lat}, ${value.lng}`;
  }
  const values = Array.isArray(value) ? value : [value];
  if (field.kind === "relation") {
    return `${start} ${values.length} ${values.length === 1 ? "record" : "records"}`;
  }
  return `${start} ${values
    .map((v) =>
      typeof v === "number" ? (kindOf(field).toText(v, field) ?? v) : choiceLabel(field, v),
    )
    .join(", ")}`;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** One value of a list filter: a choice (key or label) or a record id. */
function listValue(
  field: FieldDef,
  text: string,
): { ok: true; value: string } | { ok: false; error: string } {
  if (field.kind === "relation") {
    return UUID.test(text)
      ? { ok: true, value: text.toLowerCase() }
      : { ok: false, error: `"${text}" is not a record id` };
  }
  if (field.kind !== "select" && field.kind !== "status" && field.kind !== "multiSelect") {
    return { ok: true, value: text };
  }
  const { choices } = field.options;
  const t = text.trim().toLowerCase();
  const choice =
    choices.find((c) => c.key === t) ?? choices.find((c) => c.label.toLowerCase() === t);
  if (choice) return { ok: true, value: choice.key };
  return choices.length
    ? { ok: false, error: `"${text}" is not one of the choices` }
    : { ok: true, value: text };
}
