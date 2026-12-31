/**
 * Restore from a workspace export (ADR 0023, 0026). Always into a **new** workspace, never a
 * merge: every id in the export gets a fresh one (ids are global, and the original may
 * still exist), and references are rewritten through the same map. Credentials were never
 * exported, so anything that pointed at an account comes back without one and is listed
 * in `warnings`.
 */
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";

import { type Database, schema } from "@scrapbook/db";
import { strFromU8, unzipSync } from "fflate";
import { quoteIdent, workspaceSchemaName } from "@scrapbook/fields";
import { eq, sql } from "drizzle-orm";

import { ValidationError } from "./errors";
import { saveFile, workspaceFilesDir } from "./files";
import { revalidateType } from "./records";
import { WorkspaceScope } from "./scope";
import { syncTypeView } from "./types";
import { type Workspace, type WorkspaceSettings, createWorkspace } from "./workspaces";

type Row = Record<string, unknown>;

export type WorkspaceExportJson = {
  format: "scrapbook-workspace-export";
  version: number;
  workspace: { key: string; name: string; icon: string | null; settings: Row };
  types?: Row[];
  traits?: Row[];
  records?: {
    id: string;
    type: string | null;
    title: string | null;
    data: Row;
    links?: Record<string, string[]>;
    externalRefs?: { provider: string; externalId: string; url: string | null; origin: string }[];
    position?: number;
    createdAt?: string;
    updatedAt?: string;
  }[];
  routes?: Row[];
  rules?: Row[];
  views?: Row[];
  connectors?: Row[];
  destinations?: Row[];
  triggers?: Row[];
  importers?: Row[];
  exporters?: Row[];
  enrichers?: Row[];
  dashboardTiles?: Row[];
  files?: { id: string; name: string; contentType: string }[];
};

export type RestoreResult = {
  workspace: Workspace;
  counts: Record<string, number>;
  warnings: string[];
};

/** Reads `workspace.json` from an export zip (or takes the JSON itself). */
export function readWorkspaceExport(file: Uint8Array): WorkspaceExportJson {
  let text: string;
  if (file[0] === 0x50 && file[1] === 0x4b) {
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(file, { filter: (f) => f.name === "workspace.json" });
    } catch {
      throw new ValidationError("That file isn't a readable zip");
    }
    const json = entries["workspace.json"];
    if (!json)
      throw new ValidationError("The zip has no workspace.json; is it a Scrapbook export?");
    text = strFromU8(json);
  } else {
    text = strFromU8(file);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ValidationError("workspace.json isn't valid JSON");
  }
  const p = parsed as Partial<WorkspaceExportJson> | null;
  if (p?.format !== "scrapbook-workspace-export" || !p.workspace) {
    throw new ValidationError("This isn't a Scrapbook workspace export");
  }
  if (typeof p.version !== "number" || p.version > 1) {
    throw new ValidationError(`Export format version ${String(p.version)} isn't supported`);
  }
  return p as WorkspaceExportJson;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The first file under `prefix` in an export zip; null without one (or for plain JSON). */
function readZipFile(zip: Uint8Array, prefix: string): Uint8Array | null {
  if (zip[0] !== 0x50 || zip[1] !== 0x4b) return null;
  return Object.values(unzipSync(zip, { filter: (f) => f.name.startsWith(prefix) }))[0] ?? null;
}

/** Rewrites every string that is a known old id; leaves everything else as is. */
function remapDeep(value: unknown, ids: Map<string, string>): unknown {
  if (typeof value === "string") return ids.get(value) ?? value;
  if (Array.isArray(value)) return value.map((v) => remapDeep(v, ids));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Row).map(([k, v]) => [k, remapDeep(v, ids)]));
  }
  return value;
}

/**
 * Prepares a config row for insert: new ids, `…At` strings back to dates, and id columns
 * that point outside the export (accounts) cleared.
 */
function prepareRow(row: Row, ids: Map<string, string>, cleared: (column: string) => void): Row {
  const out = remapDeep(row, ids) as Row;
  for (const [k, v] of Object.entries(out)) {
    if (k.endsWith("At") && typeof v === "string") out[k] = new Date(v);
    if (k !== "id" && k.endsWith("Id") && typeof v === "string" && UUID.test(v)) {
      if (!ids.has(String(row[k]))) {
        out[k] = null;
        cleared(k);
      }
    }
  }
  delete out.workspaceId;
  return out;
}

/** Parents before children, so the self-reference holds at every insert. */
function parentsFirst(routes: Row[]): Row[] {
  const byId = new Map(routes.map((r) => [r.id as string, r]));
  const out: Row[] = [];
  const done = new Set<string>();
  const visit = (r: Row, depth = 0) => {
    const id = r.id as string;
    if (done.has(id) || depth > 50) return;
    const parent = r.parentId ? byId.get(r.parentId as string) : undefined;
    if (parent) visit(parent, depth + 1);
    done.add(id);
    out.push(r);
  };
  for (const r of routes) visit(r);
  return out;
}

export async function restoreWorkspace(
  db: Database,
  ownerId: string,
  file: Uint8Array,
  opts: { name?: string; filesDir: string },
): Promise<RestoreResult> {
  const data = readWorkspaceExport(file);
  const warnings: string[] = [];

  const ids = new Map<string, string>();
  const collections = [
    data.types,
    data.traits,
    data.records,
    data.routes,
    data.rules,
    data.views,
    data.connectors,
    data.destinations,
    data.triggers,
    data.importers,
    data.exporters,
    data.enrichers,
    data.dashboardTiles,
  ];
  for (const rows of collections) {
    for (const r of rows ?? []) {
      if (typeof r.id === "string") ids.set(r.id, randomUUID());
    }
  }

  const hasTraits = (data.traits?.length ?? 0) > 0;
  const settings = {
    ...(data.workspace.settings as WorkspaceSettings),
    // With traits in the export, don't seed the defaults next to them.
    seeded: hasTraits,
  } as WorkspaceSettings;
  const workspace = await createWorkspace(db, ownerId, {
    name: opts.name?.trim() || `${data.workspace.name} (restored)`,
    icon: data.workspace.icon,
    settings,
  });
  const scope = new WorkspaceScope(db, workspace.id);
  const counts: Record<string, number> = {};

  try {
    // One at a time, so only one file is unpacked in memory. Records then point at the copies;
    // a file that wasn't in the export leaves its record flagged.
    const fileIds = new Map<string, string>();
    for (const f of data.files ?? []) {
      const bytes = readZipFile(file, `files/${f.id}/`);
      if (!bytes) {
        warnings.push(`The file "${f.name}" isn't in the export`);
        continue;
      }
      const saved = await saveFile(scope, opts.filesDir, { ...f, bytes, id: randomUUID() });
      fileIds.set(f.id, saved.id);
    }
    if (fileIds.size) counts.files = fileIds.size;

    await scope.transaction(async (tx) => {
      const insertAll = async <T extends Parameters<typeof tx.insertMany>[0]>(
        table: T,
        name: string,
        rows: Row[] | undefined,
        label: (r: Row) => string = (r) => String(r.name ?? r.key ?? r.id),
      ) => {
        if (!rows?.length) return;
        const prepared = rows.map((r) =>
          prepareRow(r, ids, (column) => {
            if (column === "accountId") {
              warnings.push(`${name} "${label(r)}" needs its account connected again`);
            }
          }),
        );
        await tx.insertMany(table, prepared as never);
        counts[name] = prepared.length;
      };

      await insertAll(schema.traits, "traits", data.traits);
      await insertAll(schema.typeDefs, "types", data.types);
      await insertAll(schema.connectors, "connectors", data.connectors);
      await insertAll(schema.destinations, "destinations", data.destinations);
      await insertAll(schema.routes, "routes", data.routes && parentsFirst(data.routes));
      await insertAll(schema.rules, "rules", data.rules);

      const typeIdByKey = new Map(
        (data.types ?? []).map((t) => [t.key as string, ids.get(t.id as string)!]),
      );
      const records = data.records ?? [];
      for (let i = 0; i < records.length; i += 500) {
        const chunk = records.slice(i, i + 500).map((r) => ({
          id: ids.get(r.id)!,
          typeId: r.type ? (typeIdByKey.get(r.type) ?? null) : null,
          title: r.title,
          // Relation values come back through `links`; the ids in `data` are the old ones.
          data: remapDeep(
            Object.fromEntries(
              Object.entries(r.data ?? {}).filter(([k]) => !(r.links && k in r.links)),
            ),
            fileIds,
          ) as Row,
          source: { kind: "restore" },
          position: r.position ?? null,
          ...(r.createdAt ? { createdAt: new Date(r.createdAt) } : {}),
          ...(r.updatedAt ? { updatedAt: new Date(r.updatedAt) } : {}),
        }));
        if (chunk.length) await tx.insertMany(schema.records, chunk);
      }
      counts.records = records.length;

      const links = records.flatMap((r) =>
        Object.entries(r.links ?? {}).flatMap(([fieldKey, to]) =>
          to
            .filter((t) => ids.has(t))
            .map((t, position) => ({
              fromId: ids.get(r.id)!,
              toId: ids.get(t)!,
              fieldKey,
              position,
            })),
        ),
      );
      for (let i = 0; i < links.length; i += 1000) {
        await tx.insertMany(schema.links, links.slice(i, i + 1000));
      }
      const refs = records.flatMap((r) =>
        (r.externalRefs ?? []).map((x) => ({
          recordId: ids.get(r.id)!,
          provider: x.provider,
          externalId: x.externalId,
          url: x.url,
          origin: x.origin === "action" ? "action" : "field",
        })),
      );
      for (const ref of refs) {
        await tx.db
          .insert(schema.externalRefs)
          .values({ ...ref, workspaceId: scope.workspaceId })
          .onConflictDoNothing();
      }

      await insertAll(schema.views, "views", data.views);
      await insertAll(schema.triggers, "triggers", data.triggers);
      await insertAll(schema.importers, "importers", data.importers);
      await insertAll(schema.exporters, "exporters", data.exporters);
      await insertAll(schema.enrichers, "enrichers", data.enrichers);
      await insertAll(schema.dashboardTiles, "dashboardTiles", data.dashboardTiles);
    });
  } catch (e) {
    // Leave nothing half-restored behind.
    await rm(workspaceFilesDir(opts.filesDir, workspace.id), { recursive: true, force: true });
    await db.delete(schema.workspaces).where(eq(schema.workspaces.id, workspace.id));
    await db.execute(
      sql.raw(`drop schema if exists ${quoteIdent(workspaceSchemaName(workspace.key))} cascade`),
    );
    throw e instanceof ValidationError
      ? e
      : new ValidationError(`The export couldn't be restored: ${(e as Error).message}`);
  }

  // Views over the new schema, then recompute titles, validity and field-ref issues.
  const types = await scope.findMany(schema.typeDefs);
  for (const t of types) {
    await syncTypeView(scope, workspace, t);
    await revalidateType(scope, t.id);
  }
  const [fresh] = await db
    .select()
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, workspace.id));
  return { workspace: fresh ?? workspace, counts, warnings };
}
