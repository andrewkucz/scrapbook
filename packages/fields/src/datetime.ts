/** Date-time helpers shared by the `datetime` kind and its widgets. Pure, so clients can import it. */

const HAS_ZONE = /\d:\d{2}.*?(Z|[+-]\d{2}:?\d{2}|\b(?:GMT|UTC)(?:[+-]\d{1,2}(?::?\d{2})?)?)$/i;
const ISO_LOCAL = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?$/;
/** Looks like an ISO date or date-time, with or without an offset. */
const ISO_LIKE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}|$)/;

export function isTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** The zone's wall clock at `ms`, as if it were UTC. */
function wallMs(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(ms);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return (
    Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) +
    (((ms % 1000) + 1000) % 1000)
  );
}

/** A wall clock in `timeZone` → the instant. A time skipped by a clock change moves past it. */
function fromWall(wall: number, timeZone: string): number {
  const first = wall - (wallMs(wall, timeZone) - wall);
  const second = wall - (wallMs(first, timeZone) - first);
  return wallMs(second, timeZone) === wall ? second : Math.max(first, second);
}

/**
 * Text → an instant as `YYYY-MM-DDTHH:mm:ss.sssZ`, or null. Text without an offset is read as
 * a wall clock in `timeZone`; a bare date is that day's midnight there.
 */
export function parseDateTime(text: string, timeZone: string): string | null {
  const t = text.trim();
  if (!t) return null;
  let ms: number;
  if (HAS_ZONE.test(t)) ms = Date.parse(t);
  else {
    const wall = Date.parse(
      ISO_LOCAL.test(t) ? `${t.replace(" ", "T")}${t.length > 10 ? "" : "T00:00"}Z` : `${t} UTC`,
    );
    // Date.parse rolls over impossible ISO days in some engines ("2026-02-31"): refuse them.
    if (
      Number.isNaN(wall) ||
      (ISO_LOCAL.test(t) && new Date(wall).toISOString().slice(0, 10) !== t.slice(0, 10))
    ) {
      return null;
    }
    ms = fromWall(wall, timeZone);
  }
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** Like `parseDateTime`, but only for ISO-shaped text: safe to run on every write. */
export function normalizeDateTime(text: string, timeZone: string): string | null {
  return ISO_LIKE.test(text.trim()) ? parseDateTime(text, timeZone) : null;
}

/** An instant as a wall clock in `timeZone`: `YYYY-MM-DDTHH:mm` (what date-time inputs use). */
export function toWallClock(iso: string, timeZone: string): string | null {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : new Date(wallMs(ms, timeZone)).toISOString().slice(0, 16);
}

/** "Dec 31, 2026, 6:30 PM" in `timeZone` (default: the device's). */
export function formatDateTime(iso: string, timeZone?: string, locale?: string): string {
  return new Date(iso).toLocaleString(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  });
}
