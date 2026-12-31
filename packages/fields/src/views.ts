/**
 * View kinds (ADR 0004, 0021): generic ways to show a type's records, bound to fields by
 * field kind, never by domain. A saved view stores its kind plus a config that names fields
 * by id, so renaming a field keeps its views working. Client-safe (zod only).
 */
import { z } from "zod";

import type { FieldDef, FieldKindName } from "./defs";
import { type Filter, filterField, filtersSchema, resolveFilter } from "./filters";

export const VIEW_KINDS = [
  "table",
  "list",
  "gallery",
  "board",
  "calendar",
  "map",
  "ranked",
] as const;
export type ViewKind = (typeof VIEW_KINDS)[number];
export const viewKindSchema = z.enum(VIEW_KINDS);

/** Field-id references; sorting also accepts `SYSTEM_SORT_FIELDS`. */
const fieldRef = z.string().min(1).max(40);

export const viewConfigSchema = z.object({
  /** Fields shown (table columns, card lines), in order. Empty or absent: a sensible default. */
  fields: z.array(fieldRef).max(50).optional(),
  sort: z.object({ field: fieldRef, dir: z.enum(["asc", "desc"]) }).optional(),
  /** Which records the view shows: those that match every filter (fields by id). */
  filters: filtersSchema.optional(),
  /** Board: a select or status field; one column per choice. */
  groupBy: fieldRef.optional(),
  /** Board: hide columns with no cards. */
  hideEmptyGroups: z.boolean().optional(),
  /** Calendar: the date a record sits on, and optionally where it ends. */
  date: fieldRef.optional(),
  endDate: fieldRef.optional(),
  /** Gallery: the picture on each card (image or URL field). */
  image: fieldRef.optional(),
  /** Map: the location field. */
  geo: fieldRef.optional(),
  /** Ranked: the rank field dragging rewrites. */
  rank: fieldRef.optional(),
});
export type ViewConfig = z.infer<typeof viewConfigSchema>;

export type ViewBindingKey = "groupBy" | "date" | "endDate" | "image" | "geo" | "rank";

export interface ViewBinding {
  key: ViewBindingKey;
  label: string;
  kinds: FieldKindName[];
  required: boolean;
}

export const VIEW_KIND_INFO: Record<
  ViewKind,
  { label: string; description: string; bindings: ViewBinding[] }
> = {
  table: { label: "Table", description: "Rows and columns", bindings: [] },
  list: { label: "List", description: "One line per record; type to add or edit", bindings: [] },
  gallery: {
    label: "Gallery",
    description: "Cards with a picture",
    bindings: [
      { key: "image", label: "Picture", kinds: ["image", "url", "file"], required: false },
    ],
  },
  board: {
    label: "Board",
    description: "Columns per choice; drag cards between them",
    bindings: [{ key: "groupBy", label: "Columns", kinds: ["status", "select"], required: true }],
  },
  calendar: {
    label: "Calendar",
    description: "Records on their dates; drag to reschedule",
    bindings: [
      { key: "date", label: "Date", kinds: ["date", "datetime"], required: true },
      { key: "endDate", label: "End date", kinds: ["date", "datetime"], required: false },
    ],
  },
  map: {
    label: "Map",
    description: "Records with a location as pins",
    bindings: [{ key: "geo", label: "Location", kinds: ["geo"], required: true }],
  },
  ranked: {
    label: "Ranked",
    description: "Your own order; drag to rerank",
    bindings: [{ key: "rank", label: "Rank", kinds: ["rank"], required: true }],
  },
};

/** `_position` is the manual order that dragging in a list sets (ADR 0043). */
export const SYSTEM_SORT_FIELDS = ["_position", "_title", "_createdAt", "_updatedAt"] as const;

/** Fields a binding can use. */
export function fieldsForBinding(binding: ViewBinding, fields: FieldDef[]): FieldDef[] {
  return fields.filter((f) => binding.kinds.includes(f.kind));
}

/** View kinds the type's fields can support (every required binding has a candidate). */
export function viewKindsFor(fields: FieldDef[]): ViewKind[] {
  return VIEW_KINDS.filter((kind) =>
    VIEW_KIND_INFO[kind].bindings.every(
      (b) => !b.required || fieldsForBinding(b, fields).length > 0,
    ),
  );
}

/** A starting config: each binding gets the first field that fits. */
export function defaultViewConfig(kind: ViewKind, fields: FieldDef[]): ViewConfig {
  const config: ViewConfig = {};
  for (const b of VIEW_KIND_INFO[kind].bindings) {
    if (b.key === "endDate") continue;
    const f = fieldsForBinding(b, fields)[0];
    if (f) config[b.key] = f.id;
  }
  if (kind === "list") config.sort = { field: "_position", dir: "asc" };
  if (kind === "ranked" && config.rank) config.sort = { field: config.rank, dir: "asc" };
  if (kind === "calendar" && config.date) config.sort = { field: config.date, dir: "asc" };
  return config;
}

/**
 * Problems with a view against the type's current fields: missing required bindings, and
 * references to fields that are gone or have the wrong kind. Empty when the view is usable.
 */
export function viewIssues(kind: ViewKind, config: ViewConfig, fields: FieldDef[]): string[] {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const issues: string[] = [];
  for (const b of VIEW_KIND_INFO[kind].bindings) {
    const ref = config[b.key];
    if (!ref) {
      if (b.required) issues.push(`Pick a field for "${b.label}"`);
      continue;
    }
    const f = byId.get(ref);
    if (!f) issues.push(`The "${b.label}" field no longer exists`);
    else if (!b.kinds.includes(f.kind)) {
      issues.push(`"${f.name}" can't be used for "${b.label}"`);
    }
  }
  const sort = config.sort?.field;
  if (sort && !byId.has(sort) && !(SYSTEM_SORT_FIELDS as readonly string[]).includes(sort)) {
    issues.push("The sort field no longer exists");
  }
  for (const filter of config.filters ?? []) {
    const f = filterField(fields, filter.field, "id");
    if (!f) {
      issues.push("A filter's field no longer exists");
      continue;
    }
    const resolved = resolveFilter(filter, f);
    if (!resolved.ok) issues.push(`Filter on ${resolved.error}`);
  }
  const missing = (config.fields ?? []).filter((id) => !byId.has(id)).length;
  if (missing) issues.push(`${missing} shown field${missing === 1 ? " is" : "s are"} gone`);
  return issues;
}

/** The `records.list` sort for a view (field ids become keys). */
export function viewSort(
  config: ViewConfig,
  fields: FieldDef[],
): { sort: string; dir: "asc" | "desc" } {
  const s = config.sort;
  if (!s) return { sort: "_updatedAt", dir: "desc" };
  if ((SYSTEM_SORT_FIELDS as readonly string[]).includes(s.field)) {
    return { sort: s.field, dir: s.dir };
  }
  const f = fields.find((x) => x.id === s.field);
  return f ? { sort: f.key, dir: s.dir } : { sort: "_updatedAt", dir: "desc" };
}

/** The `records.list` filters for a view (field ids become keys). */
export function viewFilters(config: ViewConfig, fields: FieldDef[]): Filter[] | undefined {
  if (!config.filters?.length) return undefined;
  return config.filters.flatMap((filter) => {
    const f = filterField(fields, filter.field, "id");
    return f ? [{ ...filter, field: f.key }] : [];
  });
}

/** Kinds shown a page at a time; the others need all their records at once. */
export const PAGED_VIEW_KINDS: readonly ViewKind[] = ["table", "list", "gallery"];

/**
 * Ranks after moving `movedId` to `toIndex` in `orderedIds` (the current order, ranked
 * records first). Returns the full new order; the server writes 1…n.
 */
export function moveInOrder(orderedIds: string[], movedId: string, toIndex: number): string[] {
  const rest = orderedIds.filter((id) => id !== movedId);
  const i = Math.max(0, Math.min(toIndex, rest.length));
  return [...rest.slice(0, i), movedId, ...rest.slice(i)];
}
