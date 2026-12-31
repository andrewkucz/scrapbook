/**
 * Pure helpers behind the saved-view renderers (ADR 0021): which fields a view shows, how
 * records fall into board columns, ranked order, calendar events and map points. Kept free of
 * React so they can be unit tested.
 */
import type { RecordItem, View } from "@scrapbook/contract";
import {
  type Choice,
  FIELD_KIND_INFO,
  type FieldDef,
  type GeoPoint,
  type TypeSettings,
  titleFieldOf,
} from "@scrapbook/fields/defs";
import { asFileValue, filePath, isImageFile } from "@scrapbook/fields/file";
import {
  PAGED_VIEW_KINDS,
  SYSTEM_SORT_FIELDS,
  VIEW_KIND_INFO,
  type ViewConfig,
  type ViewKind,
  defaultViewConfig,
  fieldsForBinding,
  moveInOrder,
  viewFilters,
  viewSort,
} from "@scrapbook/fields/views";
import { filterField, filterOpsFor } from "@scrapbook/fields/filters";

import { PAGE_SIZE } from "./records-search";

/** Views that need all their records load up to this many (the `records.list` maximum). */
export const VIEW_LIMIT = 500;

/** `?view=` for the table every type has, on a type that opens as a list. */
export const TABLE_VIEW = "table";

/** What a type kept as a list opens to (ADR 0043). */
export const LIST_VIEW: Pick<View, "kind" | "config"> = {
  kind: "list",
  config: defaultViewConfig("list", []),
};

/**
 * `?view=<id>` on a type page, or `table`; absent means what the type opens to: the implicit
 * table, or the list for a type kept as one.
 */
export function parseViewParam(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value === TABLE_VIEW || /^[0-9a-f-]{36}$/i.test(value) ? value : undefined;
}

/** Records per page. A list is a line each, and dragging needs its neighbours: up to the maximum. */
export function viewPageSize(kind: ViewKind): number {
  return PAGED_VIEW_KINDS.includes(kind) && kind !== "list" ? PAGE_SIZE : VIEW_LIMIT;
}

/**
 * The `records.list` input for a view. Tables, lists and galleries load one page; the other
 * kinds load everything up to `VIEW_LIMIT`. A sort here overrides the view's.
 */
export function viewRecordsInput(
  type: { id: string; fields: FieldDef[] },
  view: { kind: ViewKind; config: ViewConfig },
  { sort, page = 0 }: { sort?: { sort: string; dir: "asc" | "desc" }; page?: number } = {},
) {
  const limit = viewPageSize(view.kind);
  const filters = viewFilters(view.config, type.fields);
  return {
    typeId: type.id,
    ...(filters ? { filters } : {}),
    ...(sort ?? viewSort(view.config, type.fields)),
    limit,
    offset: PAGED_VIEW_KINDS.includes(view.kind) ? page * limit : 0,
  };
}

/**
 * Why a kind can't be picked for these fields ("needs a Status or Select field"), or null
 * if it can.
 */
export function kindUnavailableReason(kind: ViewKind, fields: FieldDef[]): string | null {
  const missing = VIEW_KIND_INFO[kind].bindings.find(
    (b) => b.required && fieldsForBinding(b, fields).length === 0,
  );
  if (!missing) return null;
  const kinds = missing.kinds.map((k) => FIELD_KIND_INFO[k].label);
  return `needs a ${kinds.join(" or ")} field`;
}

/**
 * A config with references the editor can't show dropped: bindings to missing or wrong-kind
 * fields, shown fields that are gone, a sort or filter on a missing field. Saving the result clears
 * the view's issues except for bindings that still need a pick.
 */
export function sanitizeConfig(kind: ViewKind, config: ViewConfig, fields: FieldDef[]): ViewConfig {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const out: ViewConfig = { ...config };
  for (const b of VIEW_KIND_INFO[kind].bindings) {
    const f = out[b.key] ? byId.get(out[b.key]!) : undefined;
    if (!f || !b.kinds.includes(f.kind)) delete out[b.key];
  }
  if (out.fields) out.fields = out.fields.filter((id) => byId.has(id));
  const sort = out.sort?.field;
  if (sort && !byId.has(sort) && !(SYSTEM_SORT_FIELDS as readonly string[]).includes(sort)) {
    delete out.sort;
  }
  if (out.filters) {
    out.filters = out.filters.filter((filter) => {
      const f = filterField(fields, filter.field, "id");
      return f && filterOpsFor(f.kind).includes(filter.op);
    });
    if (!out.filters.length) delete out.filters;
  }
  return out;
}

/**
 * Card lines (list, gallery, board, ranked): the view's shown fields, or by default the
 * first few visible ones other than the title field and those in `exclude`.
 */
export function cardFields(
  type: { fields: FieldDef[]; settings: TypeSettings },
  config: ViewConfig,
  fallbackMax: number,
  exclude: (string | undefined)[] = [],
): FieldDef[] {
  const title = titleFieldOf(type.fields, type.settings)?.id;
  return shownFields(config, type.fields, { fallbackMax, exclude: [title, ...exclude] });
}

export function fieldById(fields: FieldDef[], id: string | undefined): FieldDef | undefined {
  return id ? fields.find((f) => f.id === id) : undefined;
}

/**
 * The fields a view shows, in its order. Without a list: every visible field, minus those
 * in `exclude` (fields the view already shows another way), capped at `fallbackMax`.
 */
export function shownFields(
  config: ViewConfig,
  fields: FieldDef[],
  { fallbackMax = Infinity, exclude = [] as (string | undefined)[] } = {},
): FieldDef[] {
  if (config.fields?.length) {
    return config.fields.flatMap((id) => fields.find((f) => f.id === id) ?? []);
  }
  return fields.filter((f) => !f.hidden && !exclude.includes(f.id)).slice(0, fallbackMax);
}

// ---------- Board ----------

export type BoardColumn = {
  /** Choice key; null is the "None" column. */
  key: string | null;
  label: string;
  color?: string;
  /** A value the field no longer offers as a choice. */
  unknown?: boolean;
  records: RecordItem[];
};

/**
 * One column per choice (in choice order), one per stored value that isn't a choice any
 * more, then "None". Records keep their incoming order inside a column.
 */
export function boardColumns(
  choices: Choice[],
  groupKey: string,
  records: RecordItem[],
  hideEmpty = false,
): BoardColumn[] {
  const columns: BoardColumn[] = choices.map((c) => ({
    key: c.key,
    label: c.label,
    color: c.color,
    records: [],
  }));
  const byKey = new Map(columns.map((c) => [c.key, c]));
  const none: BoardColumn = { key: null, label: "None", records: [] };
  for (const r of records) {
    const v = r.data[groupKey];
    if (typeof v !== "string" || v === "") {
      none.records.push(r);
      continue;
    }
    let col = byKey.get(v);
    if (!col) {
      col = { key: v, label: v, unknown: true, records: [] };
      byKey.set(v, col);
      columns.push(col);
    }
    col.records.push(r);
  }
  columns.push(none);
  return hideEmpty ? columns.filter((c) => c.records.length > 0) : columns;
}

/** Board column ids for dnd-kit (null can't be an id). */
export const NONE_COLUMN = "__none__";
export const columnId = (key: string | null) => key ?? NONE_COLUMN;
export const columnKey = (id: string) => (id === NONE_COLUMN ? null : id);

// ---------- Records cache ----------

type RecordList = { items: RecordItem[]; total: number };

/** A records list with one record's data patched (a null value removes the key). */
export function patchRecordData(
  list: RecordList,
  id: string,
  patch: Record<string, unknown>,
): RecordList {
  return {
    ...list,
    items: list.items.map((r) => {
      if (r.id !== id) return r;
      const data = { ...r.data };
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) delete data[k];
        else data[k] = v;
      }
      return { ...r, data };
    }),
  };
}

// ---------- Ranked ----------

/** Records with a numeric rank, lowest first (ties by title), and the rest in load order. */
export function splitRanked(
  records: RecordItem[],
  rankKey: string,
): { ranked: RecordItem[]; unranked: RecordItem[] } {
  const ranked: RecordItem[] = [];
  const unranked: RecordItem[] = [];
  for (const r of records) {
    const v = r.data[rankKey];
    if (typeof v === "number" && Number.isFinite(v)) ranked.push(r);
    else unranked.push(r);
  }
  ranked.sort(
    (a, b) =>
      (a.data[rankKey] as number) - (b.data[rankKey] as number) ||
      (a.title ?? "").localeCompare(b.title ?? ""),
  );
  return { ranked, unranked };
}

/**
 * The ids to send to `records.rank` after dropping `movedId` at `toIndex` of the ranked list.
 * A record from Unranked joins the ranked order; one already ranked just moves.
 */
export function rankedOrderAfterDrop(
  rankedIds: string[],
  movedId: string,
  toIndex: number,
): string[] {
  return moveInOrder(rankedIds, movedId, toIndex);
}

/** A records list where `ids` hold ranks 1…n (what the server will write). */
export function applyRanks(list: RecordList, rankKey: string, ids: string[]): RecordList {
  const rankOf = new Map(ids.map((id, i) => [id, i + 1]));
  return {
    ...list,
    items: list.items.map((r) =>
      rankOf.has(r.id) ? { ...r, data: { ...r.data, [rankKey]: rankOf.get(r.id) } } : r,
    ),
  };
}

// ---------- Calendar ----------

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The instant of a date-time value, or null if it isn't one (a plain date has no time). */
function asInstant(value: unknown): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** The day of a date or date-time value (local, for a time) as `YYYY-MM-DD`, or null. */
export function asDateOnly(value: unknown): string | null {
  const instant = asInstant(value);
  if (instant) return toDateOnly(instant);
  return typeof value === "string" && DATE_RE.test(value) ? value : null;
}

/** A date or date-time value moved by whole days; a time keeps its local clock time. */
function shiftDays(value: unknown, days: number): string | null {
  const instant = asInstant(value);
  if (instant) {
    instant.setDate(instant.getDate() + days);
    return instant.toISOString();
  }
  const day = asDateOnly(value);
  return day && addDays(day, days);
}

/** A local calendar day as `YYYY-MM-DD` (what a date field stores). */
export function toDateOnly(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** `YYYY-MM-DD` plus `days`, in UTC so DST never shifts it. */
export function addDays(dateOnly: string, days: number): string {
  const d = new Date(`${dateOnly}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export type CalendarEvent = {
  id: string;
  title: string;
  /** A day, or an instant for a timed event. */
  start: string;
  /** Exclusive: for all-day events, the day after the last day. */
  end?: string;
  allDay: boolean;
};

/**
 * Events from a date or date-time field (and an optional end); counts records without one.
 * A date gives an all-day event, a date-time a timed one.
 */
export function calendarEvents(
  records: RecordItem[],
  dateKey: string,
  endKey?: string,
): { events: CalendarEvent[]; undated: number } {
  const events: CalendarEvent[] = [];
  let undated = 0;
  for (const r of records) {
    const start = asDateOnly(r.data[dateKey]);
    if (!start) {
      undated++;
      continue;
    }
    const at = asInstant(r.data[dateKey]);
    const last = endKey ? asDateOnly(r.data[endKey]) : null;
    const until = endKey ? asInstant(r.data[endKey]) : null;
    let end: string | undefined;
    if (at && until) end = until > at ? until.toISOString() : undefined;
    else if (last && last > start) end = addDays(last, 1);
    events.push({
      id: r.id,
      title: r.title ?? "Untitled",
      start: at ? at.toISOString() : start,
      ...(end ? { end } : {}),
      allDay: !at,
    });
  }
  return { events, undated };
}

/**
 * The record update for an event moved to the day `newStart`: the start and the end (if bound
 * and set) shift by the same number of days, so the span keeps its length and its times.
 */
export function rescheduleData(
  record: RecordItem,
  dateKey: string,
  newStart: string,
  endKey?: string,
): Record<string, unknown> {
  const oldStart = asDateOnly(record.data[dateKey]);
  if (!oldStart) return { [dateKey]: newStart };
  const delta = Math.round(
    (Date.parse(`${newStart}T00:00:00Z`) - Date.parse(`${oldStart}T00:00:00Z`)) / 86_400_000,
  );
  const patch: Record<string, unknown> = { [dateKey]: shiftDays(record.data[dateKey], delta) };
  const end = endKey ? shiftDays(record.data[endKey], delta) : null;
  if (endKey && end) patch[endKey] = end;
  return patch;
}

// ---------- Map ----------

export function asGeoPoint(value: unknown): GeoPoint | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { lat, lng, label } = value as Record<string, unknown>;
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng, ...(typeof label === "string" && label ? { label } : {}) };
}

/** Records with a usable location, and how many have none. */
export function mapPoints(
  records: RecordItem[],
  geoKey: string,
): { points: { record: RecordItem; point: GeoPoint }[]; missing: number } {
  const points: { record: RecordItem; point: GeoPoint }[] = [];
  let missing = 0;
  for (const record of records) {
    const point = asGeoPoint(record.data[geoKey]);
    if (point) points.push({ record, point });
    else missing++;
  }
  return { points, missing };
}

/** `[[west, south], [east, north]]` around the points, or null with none. */
export function pointBounds(points: GeoPoint[]): [[number, number], [number, number]] | null {
  if (points.length === 0) return null;
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const p of points) {
    w = Math.min(w, p.lng);
    e = Math.max(e, p.lng);
    s = Math.min(s, p.lat);
    n = Math.max(n, p.lat);
  }
  return [
    [w, s],
    [e, n],
  ];
}

// ---------- Gallery ----------

/** The picture URL of a record (image, URL or file field), if it looks loadable. */
export function pictureUrl(record: RecordItem, key: string | undefined): string | null {
  if (!key) return null;
  const v = record.data[key];
  const file = asFileValue(v);
  if (file) return isImageFile(file) ? filePath(file.id) : null;
  return typeof v === "string" && /^(https?:\/\/\S|data:image\/)/.test(v) ? v : null;
}

// ---------- Tabs ----------

/** Views in tab order, with `id` moved by `by` places (clamped). */
export function moveView(views: View[], id: string, by: number): string[] {
  const ids = views.map((v) => v.id);
  const i = ids.indexOf(id);
  if (i < 0) return ids;
  return moveInOrder(ids, id, Math.max(0, Math.min(ids.length - 1, i + by)));
}
