/**
 * Digests (ADR 0028): some dashboard tiles, rendered on a schedule and sent through a
 * destination like any other send (webhook, an OpenAPI action such as a to-do app). The
 * destination's mapping sees `digest` (`{name, date, text, empty, tiles}`); `text` is
 * Markdown, so most mappings are one line. Sending is an ordinary run with retries and a log.
 */
import type { Digest, DigestPayload, RenderedTile } from "@scrapbook/contract";
import { schema, type Database } from "@scrapbook/db";
import { asc, eq, inArray } from "drizzle-orm";

import { listTiles, renderTile, todayIn } from "./dashboard";
import {
  type DestinationDeps,
  mapForDestination,
  mappingContext,
  sendToDestination,
} from "./destinations";
import { NotFoundError, ValidationError } from "./errors";
import { defineJob } from "./jobs";
import { WorkspaceScope } from "./scope";

type DigestRow = typeof schema.digests.$inferSelect;

export const DIGESTS_JOB = "digests.due";

async function toDigests(scope: WorkspaceScope, rows: DigestRow[]): Promise<Digest[]> {
  const ids = [...new Set(rows.map((r) => r.destinationId))];
  const dests = ids.length
    ? await scope.findMany(schema.destinations, { where: inArray(schema.destinations.id, ids) })
    : [];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    destinationId: r.destinationId,
    destinationName: dests.find((d) => d.id === r.destinationId)?.name ?? null,
    tileIds: r.tileIds,
    schedule: r.schedule === "weekly" ? "weekly" : "daily",
    hour: r.hour,
    weekday: r.weekday,
    timeZone: r.timeZone,
    skipEmpty: r.skipEmpty,
    enabled: r.enabled,
    lastSentAt: r.lastSentAt?.toISOString() ?? null,
    lastRunId: r.lastRunId,
    updatedAt: r.updatedAt.toISOString(),
  }));
}

export async function listDigests(scope: WorkspaceScope): Promise<Digest[]> {
  return toDigests(
    scope,
    await scope.findMany(schema.digests, { orderBy: asc(schema.digests.name) }),
  );
}

async function requireDigest(scope: WorkspaceScope, id: string): Promise<DigestRow> {
  const row = await scope.findById(schema.digests, id);
  if (!row) throw new NotFoundError("Digest not found");
  return row;
}

export type DigestInput = {
  name: string;
  destinationId: string;
  tileIds?: string[];
  schedule?: "daily" | "weekly";
  hour?: number;
  weekday?: number;
  timeZone?: string;
  skipEmpty?: boolean;
  enabled?: boolean;
};

function validZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

async function values(scope: WorkspaceScope, input: DigestInput) {
  if (!(await scope.findById(schema.destinations, input.destinationId))) {
    throw new ValidationError("Destination not found", [
      { field: "destinationId", message: "Not found" },
    ]);
  }
  const tileIds = input.tileIds ?? [];
  if (tileIds.length) {
    const known = new Set((await listTiles(scope)).map((t) => t.id));
    const missing = tileIds.filter((id) => !known.has(id));
    if (missing.length) {
      throw new ValidationError("Some tiles don't exist", [
        { field: "tileIds", message: missing.join(", ") },
      ]);
    }
  }
  const timeZone = input.timeZone ?? "UTC";
  if (!validZone(timeZone)) {
    throw new ValidationError(`Unknown time zone "${timeZone}"`, [
      { field: "timeZone", message: "Unknown" },
    ]);
  }
  return {
    name: input.name.trim(),
    destinationId: input.destinationId,
    tileIds,
    schedule: input.schedule ?? "daily",
    hour: input.hour ?? 8,
    weekday: input.weekday ?? 1,
    timeZone,
    skipEmpty: input.skipEmpty ?? true,
    enabled: input.enabled ?? true,
  };
}

export async function createDigest(scope: WorkspaceScope, input: DigestInput): Promise<Digest> {
  const row = await scope.insert(schema.digests, await values(scope, input));
  return (await toDigests(scope, [row]))[0]!;
}

export async function updateDigest(
  scope: WorkspaceScope,
  id: string,
  input: DigestInput,
): Promise<Digest> {
  await requireDigest(scope, id);
  const row = await scope.update(schema.digests, id, await values(scope, input));
  return (await toDigests(scope, [row!]))[0]!;
}

export async function deleteDigest(scope: WorkspaceScope, id: string): Promise<boolean> {
  await requireDigest(scope, id);
  return scope.delete(schema.digests, id);
}

// ---------- Rendering ----------

function isEmptyTile(t: RenderedTile): boolean {
  if (t.error) return false;
  if (t.inbox) return t.inbox.untriaged + t.inbox.pending + t.inbox.failed === 0;
  return (t.total ?? 0) === 0;
}

/** Markdown: a heading per tile, then its records, count or inbox line. */
export function digestText(name: string, date: string, tiles: RenderedTile[]): string {
  const out = [`# ${name} — ${date}`];
  for (const t of tiles) {
    const count = t.total !== undefined ? ` (${t.total}${t.truncated ? "+" : ""})` : "";
    out.push("", `## ${t.tile.name}${t.tile.kind === "records" ? count : ""}`);
    if (t.error) out.push(`_Couldn't render: ${t.error}_`);
    else if (t.inbox) {
      const i = t.inbox;
      out.push(
        `${i.untriaged} to triage · ${i.pending} pending · ${i.failed} failed`,
        `Last ${i.days} days: ${i.byRule} by rule · ${i.byModel} by model · ${i.byHand} by hand`,
      );
    } else if (t.tile.kind === "count") out.push(String(t.total ?? 0));
    else if (!t.records?.length) out.push("Nothing.");
    else {
      for (const r of t.records)
        out.push(`- ${r.title ?? "Untitled"}${r.line ? ` — ${r.line}` : ""}`);
      if ((t.total ?? 0) > t.records.length) out.push(`- …and ${t.total! - t.records.length} more`);
    }
  }
  return `${out.join("\n")}\n`;
}

export async function renderDigest(
  scope: WorkspaceScope,
  digest: Pick<DigestRow, "name" | "tileIds" | "timeZone">,
  now = new Date(),
): Promise<DigestPayload> {
  const all = await listTiles(scope);
  const tiles = digest.tileIds.length
    ? digest.tileIds.map((id) => all.find((t) => t.id === id)).filter((t) => !!t)
    : all;
  const rendered = await Promise.all(
    tiles.map((t) => renderTile(scope, t, { now, timeZone: digest.timeZone })),
  );
  const date = todayIn(now, digest.timeZone);
  return {
    name: digest.name,
    date,
    text: digestText(digest.name, date, rendered),
    empty: rendered.every(isEmptyTile),
    tiles: rendered.map((t) => ({
      name: t.tile.name,
      kind: t.tile.kind,
      total: t.total ?? null,
      records: t.records ?? [],
      inbox: t.inbox ?? null,
      error: t.error,
    })),
  };
}

export async function previewDigest(scope: WorkspaceScope, id: string, deps: DestinationDeps) {
  const row = await requireDigest(scope, id);
  const payload = await renderDigest(scope, row);
  const context = { ...(await mappingContext(scope, {})), digest: payload };
  const mapped = await mapForDestination(scope, row.destinationId, context, deps);
  return { payload, input: mapped.input ?? null, issues: mapped.issues };
}

export async function sendDigest(
  scope: WorkspaceScope,
  id: string,
  deps: DestinationDeps,
  opts: { now?: Date; payload?: DigestPayload } = {},
): Promise<{ runId: string }> {
  const row = await requireDigest(scope, id);
  const payload = opts.payload ?? (await renderDigest(scope, row, opts.now));
  const run = await sendToDestination(
    scope,
    {
      id: row.destinationId,
      digest: payload,
      via: { kind: "digest", id: row.id, name: row.name },
    },
    deps,
  );
  await scope.update(schema.digests, row.id, {
    lastSentAt: opts.now ?? new Date(),
    lastRunId: run.id,
  });
  return { runId: run.id };
}

// ---------- Schedule ----------

/** Local hour and weekday of `now` in `timeZone`. */
export function localClock(now: Date, timeZone: string): { hour: number; weekday: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    hourCycle: "h23",
    weekday: "short",
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  const day = parts.find((p) => p.type === "weekday")?.value ?? "Sun";
  return { hour, weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(day) };
}

/** Due when the local hour matches (and the weekday, weekly) and it wasn't sent in 20 h. */
export function digestDue(
  d: Pick<DigestRow, "enabled" | "schedule" | "hour" | "weekday" | "timeZone" | "lastSentAt">,
  now: Date,
): boolean {
  if (!d.enabled) return false;
  const clock = localClock(now, d.timeZone);
  if (clock.hour !== d.hour) return false;
  if (d.schedule === "weekly" && clock.weekday !== d.weekday) return false;
  return !d.lastSentAt || now.getTime() - d.lastSentAt.getTime() > 20 * 3_600_000;
}

/** The hourly job: sends every due digest, skipping empty ones that ask to be skipped. */
export async function runDueDigests(
  db: Database,
  deps: DestinationDeps,
  now = new Date(),
): Promise<{ sent: number; skipped: number }> {
  const rows = await db.select().from(schema.digests).where(eq(schema.digests.enabled, true));
  let sent = 0;
  let skipped = 0;
  for (const row of rows) {
    if (!digestDue(row, now)) continue;
    const scope = new WorkspaceScope(db, row.workspaceId);
    try {
      const payload = await renderDigest(scope, row, now);
      if (payload.empty && row.skipEmpty) {
        // Counts as this period's digest, so it isn't retried every hour.
        await scope.update(schema.digests, row.id, { lastSentAt: now });
        skipped++;
        continue;
      }
      await sendDigest(scope, row.id, deps, { now, payload });
      sent++;
    } catch {
      // One broken digest doesn't stop the others; its run log (if any) has the details.
    }
  }
  return { sent, skipped };
}

export function digestsJob(db: Database, deps: DestinationDeps) {
  return defineJob<Record<string, never>, { sent: number; skipped: number }>({
    name: DIGESTS_JOB,
    cron: "5 * * * *",
    retryLimit: 0,
    handler: async () => runDueDigests(db, deps),
  });
}
