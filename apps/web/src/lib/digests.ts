/**
 * Pure helpers for digests (ADR 0028): dashboard tiles sent on a schedule through a
 * destination. Drafts for the editor, schedule labels, time zones and validation issues.
 */
import type { Digest } from "@scrapbook/contract";

export const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/** 8 → "08:00". */
export function formatHour(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

/** "Daily at 08:00 (Europe/Berlin)" or "Mondays at 08:00 (UTC)". */
export function scheduleLabel(
  d: Pick<Digest, "schedule" | "hour" | "weekday" | "timeZone">,
): string {
  const when =
    d.schedule === "weekly" ? `${WEEKDAYS[d.weekday] ?? "Monday"}s` : ("Daily" as string);
  return `${when} at ${formatHour(d.hour)} (${d.timeZone})`;
}

/** The device's IANA time zone, or UTC when the runtime can't tell. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Every IANA zone the runtime knows, for the time zone suggestions. */
export function timeZoneOptions(): string[] {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return ["UTC"];
  }
}

// ---------- Editor drafts ----------

export type DigestInput = {
  name: string;
  destinationId: string;
  tileIds: string[];
  schedule: Digest["schedule"];
  hour: number;
  weekday: number;
  timeZone: string;
  skipEmpty: boolean;
  enabled: boolean;
};

/** A new digest's defaults (daily at 08:00 in `timeZone`), or an existing digest's values. */
export function draftFromDigest(digest: Digest | undefined, timeZone: string): DigestInput {
  return {
    name: digest?.name ?? "",
    destinationId: digest?.destinationId ?? "",
    tileIds: digest?.tileIds ?? [],
    schedule: digest?.schedule ?? "daily",
    hour: digest?.hour ?? 8,
    weekday: digest?.weekday ?? 1,
    timeZone: digest?.timeZone ?? timeZone,
    skipEmpty: digest?.skipEmpty ?? true,
    enabled: digest?.enabled ?? true,
  };
}

/** What the API takes: trimmed text, UTC for an empty zone. */
export function inputFromDraft(draft: DigestInput): DigestInput {
  return { ...draft, name: draft.name.trim(), timeZone: draft.timeZone.trim() || "UTC" };
}

/** The whole digest with `enabled` flipped, for the list's toggle (the update takes it all). */
export function toggledInput(digest: Digest): DigestInput & { id: string } {
  return { id: digest.id, ...draftFromDigest(digest, digest.timeZone), enabled: !digest.enabled };
}

// ---------- Tile picking ----------

/** Adds a tile at the end, once. */
export function addTileId(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids : [...ids, id];
}

export function removeTileId(ids: string[], id: string): string[] {
  return ids.filter((i) => i !== id);
}

/** Moves a tile `by` places (−1 up, +1 down), clamped to the list. */
export function moveTileId(ids: string[], id: string, by: number): string[] {
  const from = ids.indexOf(id);
  if (from < 0) return ids;
  const to = Math.max(0, Math.min(ids.length - 1, from + by));
  if (to === from) return ids;
  const next = [...ids];
  next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}

/** "All 3 tiles", "2 of 5 tiles". */
export function tilesLabel(tileIds: string[], total: number): string {
  if (tileIds.length === 0) return `All ${total} ${total === 1 ? "tile" : "tiles"}`;
  return `${tileIds.length} of ${total} ${total === 1 ? "tile" : "tiles"}`;
}

// ---------- Validation issues ----------

type Issue = { field?: string | null; path?: Array<string | number>; message?: string };

/**
 * Field messages from a validation error, keyed by top-level field (`timeZone`, `tileIds`…).
 * Core errors carry `field`; input validation carries a `path`.
 */
export function fieldIssues(error: unknown): Record<string, string> {
  if (!error || typeof error !== "object") return {};
  const data = (error as { data?: unknown }).data;
  if (!data || typeof data !== "object" || !("issues" in data) || !Array.isArray(data.issues)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const issue of data.issues as Issue[]) {
    const key = issue.field ?? (issue.path?.[0] !== undefined ? String(issue.path[0]) : null);
    if (key && issue.message && !out[key]) out[key] = issue.message;
  }
  return out;
}

// ---------- Mapping hint ----------

/** What a destination's mapping sees as `digest`, for the editor's hint. */
export const DIGEST_MAPPING_FIELDS: { key: string; help: string }[] = [
  { key: "digest.name", help: "the digest's name" },
  { key: "digest.date", help: "today in the digest's time zone, YYYY-MM-DD" },
  { key: "digest.text", help: "Markdown: a heading per tile, a bullet per record" },
  { key: "digest.empty", help: "true when every tile is empty" },
  { key: "digest.tiles", help: "the rendered tiles as JSON" },
];

export const DIGEST_MAPPING_EXAMPLE = '{"title": digest.name, "body": digest.text}';
