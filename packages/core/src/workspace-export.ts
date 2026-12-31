/**
 * Whole-workspace export (ADR 0023): a zip with
 * - `workspace.json`: types, traits, records (with links and external refs), routes, rules,
 *   views, connectors, linked websites and destinations (no credentials), triggers, importers,
 *   exporters, enrichers and dashboard tiles:
 *   enough to rebuild the workspace (`workspace-restore.ts`);
 * - `files/<id>/<name>`: uploaded files, as they are;
 * - `csv/<type>.csv`: one table per type, values as text;
 * - `markdown/<type>/<title>.md`: one note per record with YAML front matter (Obsidian).
 * Files go to `EXPORT_DIR`. Scheduled exports keep the newest N; manual ones stay until deleted.
 */
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import type { WorkspaceExport } from "@scrapbook/contract";
import { type Database, schema } from "@scrapbook/db";
import { type FieldDef, kindOf } from "@scrapbook/fields";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { type Zippable, strToU8, zipSync } from "fflate";

import { toCsv } from "./csv";
import { NotFoundError } from "./errors";
import { readFileBytes } from "./files";
import { type JobRuntime, defineJob } from "./jobs";
import { listRecords } from "./records";
import { WorkspaceScope } from "./scope";

export const WORKSPACE_EXPORT_JOB = "workspaces.export";
export const SCHEDULED_EXPORTS_JOB = "workspaces.scheduledExports";
const DEFAULT_KEEP = 7;

type ExportRow = typeof schema.workspaceExports.$inferSelect;

export type ExportDeps = { exportDir: string; filesDir: string; jobs?: JobRuntime };

function toExport(r: ExportRow): WorkspaceExport {
  return {
    id: r.id,
    status: r.status as WorkspaceExport["status"],
    trigger: r.trigger as WorkspaceExport["trigger"],
    filename: r.filename,
    bytes: r.bytes,
    counts: r.counts,
    error: r.error,
    downloadPath: r.status === "done" ? `/api/exports/${r.id}` : null,
    createdAt: r.createdAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
  };
}

export async function listWorkspaceExports(scope: WorkspaceScope): Promise<WorkspaceExport[]> {
  const rows = await scope.findMany(schema.workspaceExports, {
    orderBy: desc(schema.workspaceExports.createdAt),
    limit: 100,
  });
  return rows.map(toExport);
}

export async function getWorkspaceExport(
  scope: WorkspaceScope,
  id: string,
): Promise<WorkspaceExport> {
  const row = await scope.findById(schema.workspaceExports, id);
  if (!row) throw new NotFoundError("Export not found");
  return toExport(row);
}

/** Absolute path of a finished export's file, for downloads. */
export async function workspaceExportFile(
  scope: WorkspaceScope,
  id: string,
  exportDir: string,
): Promise<{ path: string; filename: string } | null> {
  const row = await scope.findById(schema.workspaceExports, id);
  if (!row || row.status !== "done" || !row.filename) return null;
  return { path: path.join(path.resolve(exportDir), row.filename), filename: row.filename };
}

export async function startWorkspaceExport(
  scope: WorkspaceScope,
  deps: ExportDeps,
  trigger: "manual" | "scheduled" = "manual",
): Promise<WorkspaceExport> {
  const row = await scope.insert(schema.workspaceExports, { trigger });
  if (deps.jobs) {
    await deps.jobs.send(WORKSPACE_EXPORT_JOB, {
      workspaceId: scope.workspaceId,
      exportId: row.id,
    });
  } else {
    await runWorkspaceExport(scope, row.id, deps);
  }
  return getWorkspaceExport(scope, row.id);
}

export async function deleteWorkspaceExport(
  scope: WorkspaceScope,
  id: string,
  exportDir: string,
): Promise<boolean> {
  const row = await scope.findById(schema.workspaceExports, id);
  if (!row) throw new NotFoundError("Export not found");
  if (row.filename) await rm(path.join(path.resolve(exportDir), row.filename), { force: true });
  await scope.delete(schema.workspaceExports, id);
  return true;
}

// ---------- Building ----------

const slug = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\w\s.-]+/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 80) || "untitled";

/** A YAML scalar: JSON strings and numbers are valid YAML, so lean on JSON. */
function yamlValue(value: unknown, indent = ""): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) {
    if (!value.length) return "[]";
    return value.map((v) => `\n${indent}  - ${yamlValue(v, `${indent}  `)}`).join("");
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (!entries.length) return "{}";
    return entries
      .map(([k, v]) => `\n${indent}  ${JSON.stringify(k)}: ${yamlValue(v, `${indent}  `)}`)
      .join("");
  }
  return JSON.stringify(value);
}

export function recordMarkdown(
  record: { id: string; title: string | null; data: Record<string, unknown>; createdAt: string },
  fields: FieldDef[],
  relations: Record<string, { title: string | null }[]>,
): string {
  const front: Record<string, unknown> = { id: record.id, created: record.createdAt };
  const body: string[] = [`# ${record.title ?? "Untitled"}`];
  for (const f of fields) {
    if (f.kind === "relation") {
      const titles = (relations[f.key] ?? []).map((r) => `[[${slug(r.title ?? "untitled")}]]`);
      if (titles.length) front[f.key] = titles;
      continue;
    }
    const v = record.data[f.key];
    if (v === undefined || v === null) continue;
    // Long text reads better as a section than as a front-matter string.
    if (f.kind === "longText" && typeof v === "string") body.push(`## ${f.name}\n\n${v}`);
    else front[f.key] = v;
  }
  const yaml = Object.entries(front)
    .map(([k, v]) => `${k}: ${yamlValue(v)}`)
    .join("\n");
  return `---\n${yaml}\n---\n\n${body.join("\n\n")}\n`;
}

async function allRecords(scope: WorkspaceScope) {
  const out = [];
  for (let offset = 0; ; offset += 500) {
    const page = await listRecords(scope, {
      sort: "_createdAt",
      dir: "asc",
      limit: 500,
      offset,
    });
    out.push(...page.items);
    if (page.items.length < 500) return out;
  }
}

export async function buildWorkspaceZip(
  scope: WorkspaceScope,
  filesDir: string,
): Promise<{ zip: Uint8Array; counts: Record<string, number>; key: string }> {
  const [ws] = await scope.db
    .select()
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, scope.workspaceId));
  if (!ws) throw new NotFoundError("Workspace not found");
  const [
    types,
    routes,
    rules,
    views,
    destinations,
    triggers,
    importers,
    exporters,
    records,
    traits,
    connectors,
    enrichers,
    tiles,
    uploads,
  ] = await Promise.all([
    scope.findMany(schema.typeDefs, { orderBy: asc(schema.typeDefs.createdAt) }),
    scope.findMany(schema.routes, { orderBy: asc(schema.routes.createdAt) }),
    scope.findMany(schema.rules, { orderBy: asc(schema.rules.createdAt) }),
    scope.findMany(schema.views, { orderBy: asc(schema.views.createdAt) }),
    scope.findMany(schema.destinations, { orderBy: asc(schema.destinations.createdAt) }),
    scope.findMany(schema.triggers, { orderBy: asc(schema.triggers.createdAt) }),
    scope.findMany(schema.importers, { orderBy: asc(schema.importers.createdAt) }),
    scope.findMany(schema.exporters, { orderBy: asc(schema.exporters.createdAt) }),
    allRecords(scope),
    scope.findMany(schema.traits, { orderBy: asc(schema.traits.createdAt) }),
    scope.findMany(schema.connectors, { orderBy: asc(schema.connectors.createdAt) }),
    scope.findMany(schema.enrichers, { orderBy: asc(schema.enrichers.createdAt) }),
    scope.findMany(schema.dashboardTiles, { orderBy: asc(schema.dashboardTiles.position) }),
    scope.findMany(schema.files, { orderBy: asc(schema.files.createdAt) }),
  ]);
  const strip = <T extends Record<string, unknown>>(row: T) => {
    const { workspaceId: _ws, ...rest } = row;
    return rest;
  };

  const files: Zippable = {};
  const counts: Record<string, number> = { types: types.length };
  const allExported: unknown[] = [];

  const groups: { key: string; name: string; typeId: string | undefined; fields: FieldDef[] }[] = [
    ...types.map((t) => ({
      key: t.key,
      name: t.name,
      typeId: t.id,
      fields: t.fields as FieldDef[],
    })),
    { key: "_untyped", name: "Untyped", typeId: undefined, fields: [] },
  ];
  for (const g of groups) {
    const ofGroup = records.filter((r) => r.typeId === (g.typeId ?? null));
    if (!ofGroup.length) continue;
    counts[g.key] = ofGroup.length;
    const columns = ["_id", "_title", ...g.fields.map((f) => f.key), "_created_at", "_updated_at"];
    const rows = ofGroup.map((r) => {
      const row: Record<string, unknown> = {
        _id: r.id,
        _title: r.title,
        _created_at: r.createdAt,
        _updated_at: r.updatedAt,
      };
      for (const f of g.fields) {
        row[f.key] =
          f.kind === "relation"
            ? (r.relations[f.key] ?? []).map((x) => x.title ?? x.id).join(", ")
            : kindOf(f).toText(r.data[f.key], f);
      }
      if (!g.fields.length) Object.assign(row, r.data);
      return row;
    });
    files[`csv/${g.key}.csv`] = strToU8(toCsv(rows, g.fields.length ? columns : undefined));
    const used = new Set<string>();
    for (const r of ofGroup) {
      let name = slug(r.title ?? "untitled");
      if (used.has(name.toLowerCase())) name = `${name} ${r.id.slice(-6)}`;
      used.add(name.toLowerCase());
      files[`markdown/${g.key}/${name}.md`] = strToU8(recordMarkdown(r, g.fields, r.relations));
    }
    allExported.push(
      ...ofGroup.map((r) => ({
        id: r.id,
        type: g.typeId ? g.key : null,
        title: r.title,
        data: r.data,
        links: Object.fromEntries(
          Object.entries(r.relations).map(([k, refs]) => [k, refs.map((x) => x.id)]),
        ),
        valid: r.valid,
        externalRefs: r.externalRefs.map((x) => ({
          provider: x.provider,
          externalId: x.externalId,
          url: x.url,
          origin: x.origin,
        })),
        position: r.position,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      })),
    );
  }
  counts.records = allExported.length;

  for (const u of uploads) {
    const bytes = await readFileBytes(scope, filesDir, u.id);
    // Stored, not deflated: photos and PDFs are compressed already.
    if (bytes) files[`files/${u.id}/${u.name}`] = [bytes, { level: 0 }];
  }
  if (uploads.length) counts.files = uploads.length;

  const json = {
    format: "scrapbook-workspace-export",
    version: 1,
    exportedAt: new Date().toISOString(),
    workspace: { key: ws.key, name: ws.name, icon: ws.icon, settings: ws.settings },
    types: types.map(strip),
    records: allExported,
    routes: routes.map(strip),
    rules: rules.map(strip),
    views: views.map(strip),
    // Accounts (credentials) are never exported; destinations keep only the account id.
    destinations: destinations.map(strip),
    triggers: triggers.map(strip),
    importers: importers.map(strip),
    exporters: exporters.map(strip),
    traits: traits.map(strip),
    // Connector definitions and website links only; their accounts (credentials) stay behind.
    connectors: connectors.map(strip),
    enrichers: enrichers.map(strip),
    dashboardTiles: tiles.map(strip),
    files: uploads.map(strip),
  };
  files["workspace.json"] = strToU8(JSON.stringify(json, null, 2));
  files["README.md"] = strToU8(
    `# ${ws.name}\n\nExported from Scrapbook on ${json.exportedAt}.\n\n- \`workspace.json\`: everything (types, records, routes, rules, views, destinations without credentials, triggers, importers, exporters).\n- \`files/\`: uploaded files.\n- \`csv/\`: one table per type.\n- \`markdown/\`: one note per record, with YAML front matter.\n`,
  );
  return { zip: zipSync(files, { level: 6 }), counts, key: ws.key };
}

export async function runWorkspaceExport(
  scope: WorkspaceScope,
  id: string,
  { exportDir, filesDir }: Pick<ExportDeps, "exportDir" | "filesDir">,
): Promise<void> {
  const row = await scope.findById(schema.workspaceExports, id);
  if (!row || row.status === "done") return;
  await scope.update(schema.workspaceExports, id, { status: "running" });
  try {
    const { zip, counts, key } = await buildWorkspaceZip(scope, filesDir);
    const dir = path.resolve(exportDir);
    await mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const filename = `${key}-${stamp}-${id.slice(-8)}.zip`;
    await writeFile(path.join(dir, filename), zip);
    const { size } = await stat(path.join(dir, filename));
    await scope.update(schema.workspaceExports, id, {
      status: "done",
      filename,
      bytes: size,
      counts,
      finishedAt: new Date(),
    });
  } catch (e) {
    await scope.update(schema.workspaceExports, id, {
      status: "failed",
      error: (e as Error).message,
      finishedAt: new Date(),
    });
  }
}

/** Deletes scheduled exports beyond the newest `keep`. */
async function pruneScheduled(scope: WorkspaceScope, keep: number, exportDir: string) {
  const rows = await scope.findMany(schema.workspaceExports, {
    where: eq(schema.workspaceExports.trigger, "scheduled"),
    orderBy: desc(schema.workspaceExports.createdAt),
  });
  for (const r of rows.slice(keep)) await deleteWorkspaceExport(scope, r.id, exportDir);
}

/**
 * Hourly: starts an export for each workspace whose schedule is due (daily: none in the last
 * 24 h; weekly: none in 7 days), then prunes old scheduled ones.
 */
export async function runScheduledExports(db: Database, deps: ExportDeps): Promise<number> {
  const workspaces = await db.select().from(schema.workspaces);
  let started = 0;
  for (const ws of workspaces) {
    const schedule = ws.settings.exportSchedule;
    if (!schedule || schedule === "off") continue;
    const scope = new WorkspaceScope(db, ws.id);
    const windowMs = (schedule === "daily" ? 1 : 7) * 86_400_000 - 30 * 60_000;
    const [last] = await scope.findMany(schema.workspaceExports, {
      where: and(
        eq(schema.workspaceExports.trigger, "scheduled"),
        inArray(schema.workspaceExports.status, ["queued", "running", "done"]),
      ),
      orderBy: desc(schema.workspaceExports.createdAt),
      limit: 1,
    });
    if (last && Date.now() - last.createdAt.getTime() < windowMs) continue;
    await startWorkspaceExport(scope, deps, "scheduled");
    await pruneScheduled(scope, ws.settings.exportKeep ?? DEFAULT_KEEP, deps.exportDir);
    started++;
  }
  return started;
}

export function workspaceExportJobs(
  db: Database,
  scopeFor: (workspaceId: string) => WorkspaceScope,
  deps: ExportDeps,
) {
  return [
    defineJob<{ workspaceId: string; exportId: string }, { ok: boolean }>({
      name: WORKSPACE_EXPORT_JOB,
      retryLimit: 0,
      handler: async (job) => {
        await runWorkspaceExport(scopeFor(job.data.workspaceId), job.data.exportId, deps);
        return { ok: true };
      },
    }),
    defineJob<Record<string, never>, { started: number }>({
      name: SCHEDULED_EXPORTS_JOB,
      cron: "17 * * * *",
      retryLimit: 0,
      handler: async () => ({ started: await runScheduledExports(db, deps) }),
    }),
  ];
}

/** An export's file if it belongs to one of the owner's workspaces (downloads by session). */
export async function exportFileForOwner(
  db: Database,
  ownerId: string,
  id: string,
  exportDir: string,
): Promise<{ path: string; filename: string } | null> {
  const [row] = await db
    .select({ workspaceId: schema.workspaceExports.workspaceId })
    .from(schema.workspaceExports)
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.workspaceExports.workspaceId))
    .where(and(eq(schema.workspaceExports.id, id), eq(schema.workspaces.ownerId, ownerId)));
  if (!row) return null;
  return workspaceExportFile(new WorkspaceScope(db, row.workspaceId), id, exportDir);
}
