/** Pure helpers for the dashboard: tile editor drafts, starters and labels (ADR 0025). */
import type { InboxHealth, TileConfig, TileKind, TypeDef } from "@scrapbook/contract";
import type { FieldDef } from "@scrapbook/fields/defs";

export type TileInput = { name: string; kind: TileKind; config: TileConfig };

export const TILE_KIND_INFO: Record<TileKind, { label: string; description: string }> = {
  records: { label: "Records", description: "A list of matching records with an optional line" },
  count: { label: "Count", description: "How many records match, as one big number" },
  inbox: { label: "Inbox", description: "What's waiting in the inbox and who routed what" },
};

export const SYSTEM_TILE_SORTS = [
  { value: "_updatedAt", label: "Last updated" },
  { value: "_createdAt", label: "Created" },
  { value: "_title", label: "Record title" },
] as const;

export const DEFAULT_RECORDS_LIMIT = 10;
export const DEFAULT_INBOX_DAYS = 7;

/** What the tile editor edits: every config value as a form value. */
export type TileDraft = {
  name: string;
  kind: TileKind;
  typeId: string;
  filter: string;
  template: string;
  /** Empty means the default, last updated first. */
  sortField: string;
  sortDir: "asc" | "desc";
  limit: string;
  days: string;
};

export function draftFromTile(tile?: TileInput): TileDraft {
  const c = tile?.config ?? {};
  return {
    name: tile?.name ?? "",
    kind: tile?.kind ?? "records",
    typeId: c.typeId ?? "",
    filter: c.filter ?? "",
    template: c.template ?? "",
    sortField: c.sort?.field ?? "",
    sortDir: c.sort?.dir ?? "desc",
    limit: c.limit != null ? String(c.limit) : "",
    days: c.days != null ? String(c.days) : "",
  };
}

function intIn(value: string, min: number, max: number): number | null {
  const n = Number(value.trim());
  if (!value.trim() || !Number.isInteger(n)) return null;
  return Math.min(max, Math.max(min, n));
}

/** The tile a draft saves as, with only the config that applies to its kind. */
export function tileFromDraft(d: TileDraft): TileInput {
  const name = d.name.trim();
  if (d.kind === "inbox") {
    const days = intIn(d.days, 1, 365);
    return { name, kind: d.kind, config: days ? { days } : {} };
  }
  const config: TileConfig = { typeId: d.typeId || null };
  if (d.filter.trim()) config.filter = d.filter.trim();
  if (d.sortField) config.sort = { field: d.sortField, dir: d.sortDir };
  if (d.kind === "records") {
    const limit = intIn(d.limit, 1, 50);
    if (limit) config.limit = limit;
    if (d.template.trim()) config.template = d.template.trim();
  }
  return { name, kind: d.kind, config };
}

/** Why a draft can't be saved or previewed yet, or null. */
export function draftProblem(d: TileDraft): string | null {
  if (d.kind !== "inbox" && !d.typeId) return "Pick a type";
  return null;
}

/** The name a tile gets when the user hasn't typed one. */
export function defaultTileName(kind: TileKind, typeName?: string): string {
  if (kind === "inbox") return "Inbox";
  if (!typeName) return TILE_KIND_INFO[kind].label;
  return kind === "count" ? `${typeName} count` : typeName;
}

/** "12 total", or "at least 2000 total" when the tile stopped scanning. */
export function totalLabel(total: number, truncated?: boolean): string {
  return `${truncated ? "at least " : ""}${total} total`;
}

export function inboxDecisionsLabel(h: InboxHealth): string {
  const days = h.days === 1 ? "last day" : `last ${h.days} days`;
  return `${days}: by rule ${h.byRule} · model ${h.byModel} · by hand ${h.byHand}`;
}

/** The ids with `id` moved `by` places (clamped); unchanged when it can't move. */
export function moveTile(ids: string[], id: string, by: number): string[] {
  const from = ids.indexOf(id);
  if (from < 0) return ids;
  const to = Math.max(0, Math.min(ids.length - 1, from + by));
  if (to === from) return ids;
  const next = [...ids];
  next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}

/** `record.data.<key>`, quoting keys that aren't plain JSONata names. */
export function dataPath(key: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)
    ? `record.data.${key}`
    : `record.data.\`${key.replaceAll("`", "")}\``;
}

export function firstDateField(fields: FieldDef[]): FieldDef | undefined {
  return fields.find((f) => f.kind === "date");
}

export type Starter = { id: string; label: string; description: string; tile: TileInput };

/**
 * One-click tiles for an empty dashboard, built only from the workspace's types: the inbox,
 * "recently added" per type, and "due today or earlier" for types with a date field.
 */
export function starterTiles(types: Pick<TypeDef, "id" | "name" | "fields">[]): Starter[] {
  const starters: Starter[] = [
    {
      id: "inbox",
      label: "Inbox",
      description: "Untriaged, pending and failed items",
      tile: { name: "Inbox", kind: "inbox", config: { days: DEFAULT_INBOX_DAYS } },
    },
  ];
  for (const t of types) {
    starters.push({
      id: `recent:${t.id}`,
      label: `Recently added ${t.name}`,
      description: "The newest five records",
      tile: {
        name: `Recently added: ${t.name}`,
        kind: "records",
        config: { typeId: t.id, sort: { field: "_createdAt", dir: "desc" }, limit: 5 },
      },
    });
    const date = firstDateField(t.fields);
    if (date) {
      starters.push({
        id: `due:${t.id}:${date.key}`,
        label: `${t.name} due today or earlier`,
        description: `${date.name} is today or before`,
        tile: {
          name: `${t.name}: ${date.name} today or earlier`,
          kind: "records",
          config: {
            typeId: t.id,
            filter: `${dataPath(date.key)} <= today`,
            sort: { field: date.key, dir: "asc" },
            limit: 10,
            template: dataPath(date.key),
          },
        },
      });
    }
  }
  return starters;
}
