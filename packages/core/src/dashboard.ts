/**
 * Dashboard tiles (ADR 0025). A tile stores a query (type + JSONata filter + sort) and a
 * template; nothing is cached, every read renders. A tile whose expression fails shows the
 * error and the rest of the dashboard still renders.
 */
import type { InboxHealth, RenderedTile, Tile, TileConfig, TileKind } from "@scrapbook/contract";
import { tileConfigSchema, tileKindSchema } from "@scrapbook/contract";
import { MappingError, compileMapping, evaluateMapping } from "@scrapbook/connectors";
import { schema } from "@scrapbook/db";
import { asc, count, eq, gte, inArray, max, ne } from "drizzle-orm";

import { NotFoundError, ValidationError } from "./errors";
import { recordContext } from "./exporters";
import { listRecords } from "./records";
import type { WorkspaceScope } from "./scope";

type TileRow = typeof schema.dashboardTiles.$inferSelect;
type TileInput = { name: string; kind: TileKind; config: TileConfig };

/** A filtered tile looks at most this many records (newest-sorted first by the tile's sort). */
export const TILE_SCAN_LIMIT = 2000;
const PAGE = 500;
const EVAL_TIMEOUT_MS = 200;

function toTile(row: TileRow): Tile {
  return {
    id: row.id,
    name: row.name,
    kind: tileKindSchema.catch("records").parse(row.kind),
    config: tileConfigSchema.catch({}).parse(row.config),
    position: row.position,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function compileOrThrow(expr: string, field: string) {
  try {
    compileMapping(expr);
  } catch (e) {
    const message = (e as MappingError).message;
    throw new ValidationError(`The ${field} isn't valid JSONata: ${message}`, [{ field, message }]);
  }
}

async function checkTile(scope: WorkspaceScope, input: TileInput): Promise<TileConfig> {
  const c = input.config;
  if (input.kind === "inbox") return { days: c.days ?? 7 };
  if (!c.typeId) {
    throw new ValidationError("Pick a type", [{ field: "typeId", message: "Required" }]);
  }
  if (!(await scope.findById(schema.typeDefs, c.typeId))) {
    throw new ValidationError("Type not found", [{ field: "typeId", message: "Not found" }]);
  }
  const filter = c.filter?.trim() || null;
  const template = input.kind === "records" ? c.template?.trim() || null : null;
  if (filter) compileOrThrow(filter, "filter");
  if (template) compileOrThrow(template, "template");
  return {
    typeId: c.typeId,
    filter,
    sort: c.sort ?? null,
    limit: input.kind === "records" ? (c.limit ?? 10) : null,
    template,
  };
}

export async function listTiles(scope: WorkspaceScope): Promise<Tile[]> {
  const rows = await scope.findMany(schema.dashboardTiles, {
    orderBy: asc(schema.dashboardTiles.position),
  });
  return rows.map(toTile);
}

export async function createTile(scope: WorkspaceScope, input: TileInput): Promise<Tile> {
  const config = await checkTile(scope, input);
  const [last] = await scope.db
    .select({ n: max(schema.dashboardTiles.position) })
    .from(schema.dashboardTiles)
    .where(scope.where(schema.dashboardTiles));
  const row = await scope.insert(schema.dashboardTiles, {
    name: input.name.trim(),
    kind: input.kind,
    config,
    position: (last?.n ?? -1) + 1,
  });
  return toTile(row);
}

export async function updateTile(
  scope: WorkspaceScope,
  id: string,
  input: TileInput,
): Promise<Tile> {
  const config = await checkTile(scope, input);
  const row = await scope.update(schema.dashboardTiles, id, {
    name: input.name.trim(),
    kind: input.kind,
    config,
  });
  if (!row) throw new NotFoundError("Tile not found");
  return toTile(row);
}

export async function deleteTile(scope: WorkspaceScope, id: string): Promise<boolean> {
  if (!(await scope.delete(schema.dashboardTiles, id))) throw new NotFoundError("Tile not found");
  return true;
}

export async function reorderTiles(scope: WorkspaceScope, ids: string[]): Promise<Tile[]> {
  const rows = await scope.findMany(schema.dashboardTiles, {
    orderBy: asc(schema.dashboardTiles.position),
  });
  const known = new Set(rows.map((r) => r.id));
  const order = ids.filter((id) => known.has(id));
  for (const r of rows) if (!order.includes(r.id)) order.push(r.id);
  await scope.transaction(async (tx) => {
    for (const [position, id] of order.entries()) {
      await tx.update(schema.dashboardTiles, id, { position });
    }
  });
  return listTiles(scope);
}

/** `YYYY-MM-DD` in `timeZone` (UTC when missing or unknown). */
export function todayIn(now: Date, timeZone?: string): string {
  const format = (tz: string) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  try {
    return format(timeZone || "UTC");
  } catch {
    return format("UTC");
  }
}

export type RenderOptions = { timeZone?: string; now?: Date };

async function inboxHealth(scope: WorkspaceScope, days: number, now: Date): Promise<InboxHealth> {
  const i = schema.inboxItems;
  const d = schema.decisionLog;
  const since = new Date(now.getTime() - days * 86_400_000);
  const [statuses, deciders] = await Promise.all([
    scope.db
      .select({ status: i.status, n: count() })
      .from(i)
      .where(scope.where(i, inArray(i.status, ["new", "classified", "triage", "failed"])))
      .groupBy(i.status),
    scope.db
      .select({ by: d.decidedBy, n: count() })
      .from(d)
      .where(scope.where(d, gte(d.createdAt, since), ne(d.finalKind, "triage")))
      .groupBy(d.decidedBy),
  ]);
  const s = (k: string) => statuses.find((x) => x.status === k)?.n ?? 0;
  const by = (k: string) => deciders.find((x) => x.by === k)?.n ?? 0;
  return {
    untriaged: s("triage"),
    pending: s("new") + s("classified"),
    failed: s("failed"),
    days,
    byRule: by("rule"),
    byModel: by("llm"),
    byHand: by("user"),
  };
}

function asLine(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

async function renderRecords(
  scope: WorkspaceScope,
  tile: Tile,
  opts: { today: string; now: Date },
): Promise<RenderedTile> {
  const c = tile.config;
  const type = c.typeId ? await scope.findById(schema.typeDefs, c.typeId) : null;
  if (!type) return { tile, records: [], total: 0, error: "The tile's type no longer exists" };
  const [ws] = await scope.db
    .select({ key: schema.workspaces.key, name: schema.workspaces.name })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, scope.workspaceId));
  const typeRef = { id: type.id, key: type.key, name: type.name };
  const limit = tile.kind === "records" ? (c.limit ?? 10) : 0;
  const query = {
    typeId: type.id,
    sort: c.sort?.field ?? "_updatedAt",
    dir: c.sort?.dir ?? ("desc" as const),
  };

  const shown: NonNullable<RenderedTile["records"]> = [];
  const extra = { today: opts.today, now: opts.now.toISOString() };
  const show = async (item: Awaited<ReturnType<typeof listRecords>>["items"][number]) => {
    const line = c.template
      ? asLine(
          await evaluateMapping(
            c.template,
            { ...recordContext(item, typeRef, ws!), ...extra },
            { timeoutMs: EVAL_TIMEOUT_MS },
          ),
        )
      : null;
    shown.push({ id: item.id, title: item.title, line });
  };

  try {
    // No filter: the database counts and pages.
    if (!c.filter) {
      const page = await listRecords(scope, { ...query, limit: Math.max(limit, 1) });
      for (const item of page.items.slice(0, limit)) await show(item);
      return {
        tile,
        records: tile.kind === "records" ? shown : undefined,
        total: page.total,
        error: null,
      };
    }
    let total = 0;
    let scanned = 0;
    let truncated = false;
    for (let offset = 0; ; offset += PAGE) {
      const page = await listRecords(scope, { ...query, limit: PAGE, offset });
      for (const item of page.items) {
        const ctx = { ...recordContext(item, typeRef, ws!), ...extra };
        if ((await evaluateMapping(c.filter, ctx, { timeoutMs: EVAL_TIMEOUT_MS })) !== true) {
          continue;
        }
        total++;
        if (shown.length < limit) await show(item);
      }
      scanned += page.items.length;
      if (page.items.length < PAGE) break;
      if (scanned >= TILE_SCAN_LIMIT) {
        truncated = true;
        break;
      }
    }
    return {
      tile,
      records: tile.kind === "records" ? shown : undefined,
      total,
      truncated: truncated || undefined,
      error: null,
    };
  } catch (e) {
    return {
      tile,
      records: tile.kind === "records" ? [] : undefined,
      total: 0,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export async function renderTile(
  scope: WorkspaceScope,
  tile: Tile,
  opts: RenderOptions = {},
): Promise<RenderedTile> {
  const now = opts.now ?? new Date();
  if (tile.kind === "inbox") {
    return { tile, inbox: await inboxHealth(scope, tile.config.days ?? 7, now), error: null };
  }
  return renderRecords(scope, tile, { now, today: todayIn(now, opts.timeZone) });
}

export async function renderDashboard(
  scope: WorkspaceScope,
  opts: RenderOptions = {},
): Promise<RenderedTile[]> {
  const tiles = await listTiles(scope);
  return Promise.all(tiles.map((t) => renderTile(scope, t, opts)));
}

/** Renders an unsaved tile; invalid configs throw like a save would. */
export async function previewTile(
  scope: WorkspaceScope,
  input: TileInput,
  opts: RenderOptions = {},
): Promise<RenderedTile> {
  const config = await checkTile(scope, input);
  const tile: Tile = {
    id: "00000000-0000-4000-8000-000000000000",
    name: input.name,
    kind: input.kind,
    config,
    position: 0,
    updatedAt: new Date().toISOString(),
  };
  return renderTile(scope, tile, opts);
}
