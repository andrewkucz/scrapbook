/**
 * Exporters (ADR 0023): render a type's records as a file another app can import, through a
 * JSONata mapping per record. Run on demand; the result is returned, not stored.
 */
import { MappingError, compileMapping, evaluateMapping } from "@scrapbook/connectors";
import type { Exporter, RecordItem } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import { desc, eq, inArray } from "drizzle-orm";

import { toCsv } from "./csv";
import type { MappingContext } from "./destinations";
import { NotFoundError, ValidationError } from "./errors";
import { listRecords } from "./records";
import type { WorkspaceScope } from "./scope";
import templates from "./seeds/export-templates.json" with { type: "json" };

type ExporterRow = typeof schema.exporters.$inferSelect;
type Format = "csv" | "json";

export const EXPORT_TEMPLATES = templates as {
  key: string;
  name: string;
  description: string;
  format: Format;
  mapping: string;
  filter: string | null;
  columns: string[] | null;
}[];

async function toExporters(scope: WorkspaceScope, rows: ExporterRow[]): Promise<Exporter[]> {
  const typeIds = [...new Set(rows.map((r) => r.typeId))];
  const types = typeIds.length
    ? await scope.findMany(schema.typeDefs, { where: inArray(schema.typeDefs.id, typeIds) })
    : [];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    typeId: r.typeId,
    typeName: types.find((t) => t.id === r.typeId)?.name ?? null,
    format: r.format as Format,
    mapping: r.mapping,
    filter: r.filter,
    columns: r.columns,
    updatedAt: r.updatedAt.toISOString(),
  }));
}

export async function listExporters(scope: WorkspaceScope): Promise<Exporter[]> {
  return toExporters(
    scope,
    await scope.findMany(schema.exporters, { orderBy: desc(schema.exporters.createdAt) }),
  );
}

async function requireExporter(scope: WorkspaceScope, id: string): Promise<ExporterRow> {
  const row = await scope.findById(schema.exporters, id);
  if (!row) throw new NotFoundError("Exporter not found");
  return row;
}

export async function getExporter(scope: WorkspaceScope, id: string): Promise<Exporter> {
  const [e] = await toExporters(scope, [await requireExporter(scope, id)]);
  return e!;
}

type ExporterConfig = {
  typeId: string;
  format?: Format;
  mapping: string;
  filter?: string | null;
  columns?: string[] | null;
};

function compileOrThrow(expr: string, field: string) {
  try {
    compileMapping(expr);
  } catch (e) {
    const message = (e as MappingError).message;
    throw new ValidationError(`The ${field} isn't valid JSONata: ${message}`, [{ field, message }]);
  }
}

async function checkConfig(scope: WorkspaceScope, input: ExporterConfig) {
  const type = await scope.findById(schema.typeDefs, input.typeId);
  if (!type)
    throw new ValidationError("Type not found", [{ field: "typeId", message: "Not found" }]);
  compileOrThrow(input.mapping, "mapping");
  if (input.filter) compileOrThrow(input.filter, "filter");
  return type;
}

const configValues = (input: ExporterConfig & { name: string }) => ({
  name: input.name.trim(),
  typeId: input.typeId,
  format: input.format ?? "csv",
  mapping: input.mapping,
  filter: input.filter?.trim() || null,
  columns: input.columns?.length ? input.columns : null,
});

export async function createExporter(
  scope: WorkspaceScope,
  input: ExporterConfig & { name: string },
): Promise<Exporter> {
  await checkConfig(scope, input);
  const row = await scope.insert(schema.exporters, configValues(input));
  return getExporter(scope, row.id);
}

export async function updateExporter(
  scope: WorkspaceScope,
  id: string,
  input: ExporterConfig & { name: string },
): Promise<Exporter> {
  await requireExporter(scope, id);
  await checkConfig(scope, input);
  await scope.update(schema.exporters, id, { ...configValues(input), updatedAt: new Date() });
  return getExporter(scope, id);
}

export async function deleteExporter(scope: WorkspaceScope, id: string): Promise<boolean> {
  if (!(await scope.delete(schema.exporters, id))) throw new NotFoundError("Exporter not found");
  return true;
}

/** The record as mappings see it (same shape as destinations). */
export function recordContext(
  item: RecordItem,
  type: { id: string; key: string; name: string } | null,
  workspace: { key: string; name: string },
): MappingContext {
  return {
    url: null,
    record: {
      id: item.id,
      title: item.title,
      type,
      data: item.data,
      relations: Object.fromEntries(
        Object.entries(item.relations).map(([k, refs]) => [
          k,
          refs.map((r) => ({ id: r.id, title: r.title })),
        ]),
      ),
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    },
    workspace,
  };
}

/** Every record of a type, a page at a time, oldest first. */
export async function* recordsOfType(scope: WorkspaceScope, typeId: string, limit = Infinity) {
  let offset = 0;
  let yielded = 0;
  while (yielded < limit) {
    const page = await listRecords(scope, {
      typeId,
      sort: "_createdAt",
      dir: "asc",
      limit: 500,
      offset,
    });
    for (const item of page.items) {
      if (yielded >= limit) return;
      yielded++;
      yield item;
    }
    if (page.items.length < 500) return;
    offset += 500;
  }
}

export type ExportFile = {
  filename: string;
  contentType: string;
  content: string;
  count: number;
  errors: { recordId: string; message: string }[];
};

async function render(
  scope: WorkspaceScope,
  config: ExporterConfig & { name?: string },
  limit = Infinity,
): Promise<ExportFile> {
  const type = await checkConfig(scope, config);
  const [ws] = await scope.db
    .select({ key: schema.workspaces.key, name: schema.workspaces.name })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, scope.workspaceId));
  const typeRef = { id: type.id, key: type.key, name: type.name };
  const rows: Record<string, unknown>[] = [];
  const errors: ExportFile["errors"] = [];
  for await (const item of recordsOfType(scope, type.id)) {
    if (rows.length >= limit) break;
    const ctx = recordContext(item, typeRef, ws!);
    try {
      if (config.filter && (await evaluateMapping(config.filter, ctx)) !== true) continue;
      const row = await evaluateMapping(config.mapping, ctx);
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        throw new Error("The mapping must produce an object");
      }
      rows.push(row as Record<string, unknown>);
    } catch (e) {
      if (errors.length < 20) errors.push({ recordId: item.id, message: (e as Error).message });
    }
  }
  const format = config.format ?? "csv";
  const base =
    (config.name ?? type.name).replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "export";
  const stamp = new Date().toISOString().slice(0, 10);
  return format === "json"
    ? {
        filename: `${base}-${stamp}.json`,
        contentType: "application/json",
        content: `${JSON.stringify(rows, null, 2)}\n`,
        count: rows.length,
        errors,
      }
    : {
        filename: `${base}-${stamp}.csv`,
        contentType: "text/csv",
        content: toCsv(rows, config.columns ?? undefined),
        count: rows.length,
        errors,
      };
}

export function previewExport(
  scope: WorkspaceScope,
  input: ExporterConfig & { limit?: number },
): Promise<ExportFile> {
  return render(scope, input, input.limit ?? 10);
}

export async function runExporter(scope: WorkspaceScope, id: string): Promise<ExportFile> {
  const row = await requireExporter(scope, id);
  return render(scope, {
    name: row.name,
    typeId: row.typeId,
    format: row.format as Format,
    mapping: row.mapping,
    filter: row.filter,
    columns: row.columns,
  });
}
