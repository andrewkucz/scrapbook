/**
 * Importers (ADR 0023): CSV → type through a JSONata mapping, re-runnable. With a match field,
 * a row whose value matches an existing record updates it (or leaves it alone if nothing
 * changed), so the same export can be imported again after the source grows.
 *
 * Imports are bulk loads, not events: they don't fire triggers (like type migrations).
 */
import { MappingError, compileMapping, evaluateMapping } from "@scrapbook/connectors";
import type { ImportPreviewRow, ImportRun, Importer } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import {
  type FieldDef,
  isEmptyValue,
  kindOf,
  normalizeRecordData,
  toKey,
  validateRecordData,
} from "@scrapbook/fields";
import { desc, eq, inArray, isNull, sql } from "drizzle-orm";

import { type CsvTable, parseCsv } from "./csv";
import { NotFoundError, ValidationError } from "./errors";
import { type JobRuntime, defineJob } from "./jobs";
import { createRecord, updateRecord } from "./records";
import type { WorkspaceScope } from "./scope";

export const IMPORT_JOB = "importers.run";
const MAX_ROWS = 20_000;
const MAX_ERRORS = 50;

type ImporterRow = typeof schema.importers.$inferSelect;
type RunRow = typeof schema.importRuns.$inferSelect;

/** Kinds whose text is already the value; everything else goes through `fromText`. */
const TEXT_KINDS = new Set(["text", "longText", "url", "image"]);

function toRun(r: RunRow): ImportRun {
  return {
    id: r.id,
    importerId: r.importerId,
    filename: r.filename,
    status: r.status as ImportRun["status"],
    total: r.total,
    created: r.created,
    updated: r.updated,
    unchanged: r.unchanged,
    failed: r.failed,
    invalid: r.invalid,
    errors: r.errors,
    error: r.error,
    createdAt: r.createdAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
  };
}

async function toImporters(scope: WorkspaceScope, rows: ImporterRow[]): Promise<Importer[]> {
  const ids = rows.map((r) => r.id);
  const typeIds = [...new Set(rows.map((r) => r.typeId))];
  const [types, runs] = await Promise.all([
    typeIds.length
      ? scope.findMany(schema.typeDefs, { where: inArray(schema.typeDefs.id, typeIds) })
      : [],
    ids.length
      ? scope.findMany(schema.importRuns, {
          where: inArray(schema.importRuns.importerId, ids),
          orderBy: desc(schema.importRuns.createdAt),
        })
      : [],
  ]);
  return rows.map((r) => {
    const last = runs.find((x) => x.importerId === r.id);
    return {
      id: r.id,
      name: r.name,
      typeId: r.typeId,
      typeName: types.find((t) => t.id === r.typeId)?.name ?? null,
      format: "csv",
      mapping: r.mapping,
      matchField: r.matchField,
      lastRun: last ? toRun(last) : null,
      updatedAt: r.updatedAt.toISOString(),
    };
  });
}

export async function listImporters(scope: WorkspaceScope): Promise<Importer[]> {
  return toImporters(
    scope,
    await scope.findMany(schema.importers, { orderBy: desc(schema.importers.createdAt) }),
  );
}

async function requireImporter(scope: WorkspaceScope, id: string): Promise<ImporterRow> {
  const row = await scope.findById(schema.importers, id);
  if (!row) throw new NotFoundError("Importer not found");
  return row;
}

export async function getImporter(scope: WorkspaceScope, id: string): Promise<Importer> {
  const [i] = await toImporters(scope, [await requireImporter(scope, id)]);
  return i!;
}

type ImporterConfig = { typeId: string; mapping: string; matchField?: string | null };

async function loadFields(scope: WorkspaceScope, typeId: string): Promise<FieldDef[]> {
  const type = await scope.findById(schema.typeDefs, typeId);
  if (!type) {
    throw new ValidationError("Type not found", [{ field: "typeId", message: "Not found" }]);
  }
  return type.fields as FieldDef[];
}

async function checkConfig(scope: WorkspaceScope, input: ImporterConfig): Promise<FieldDef[]> {
  const fields = await loadFields(scope, input.typeId);
  try {
    compileMapping(input.mapping);
  } catch (e) {
    const message = (e as MappingError).message;
    throw new ValidationError(`The mapping isn't valid JSONata: ${message}`, [
      { field: "mapping", message },
    ]);
  }
  if (input.matchField) {
    const f = fields.find((x) => x.key === input.matchField);
    if (!f || f.kind === "relation") {
      throw new ValidationError(`"${input.matchField}" can't identify records`, [
        { field: "matchField", message: "Pick a field of this type (not a relation)" },
      ]);
    }
  }
  return fields;
}

export async function createImporter(
  scope: WorkspaceScope,
  input: ImporterConfig & { name: string },
): Promise<Importer> {
  await checkConfig(scope, input);
  const row = await scope.insert(schema.importers, {
    name: input.name.trim(),
    typeId: input.typeId,
    mapping: input.mapping,
    matchField: input.matchField || null,
  });
  return getImporter(scope, row.id);
}

export async function updateImporter(
  scope: WorkspaceScope,
  id: string,
  input: ImporterConfig & { name: string },
): Promise<Importer> {
  await requireImporter(scope, id);
  await checkConfig(scope, input);
  await scope.update(schema.importers, id, {
    name: input.name.trim(),
    typeId: input.typeId,
    mapping: input.mapping,
    matchField: input.matchField || null,
    updatedAt: new Date(),
  });
  return getImporter(scope, id);
}

export async function deleteImporter(scope: WorkspaceScope, id: string): Promise<boolean> {
  if (!(await scope.delete(schema.importers, id))) throw new NotFoundError("Importer not found");
  return true;
}

// ---------- Reading files ----------

function readFile(file: string): CsvTable {
  const table = parseCsv(file);
  if (!table.headers.length) throw new ValidationError("The file has no header row");
  if (table.rows.length > MAX_ROWS) {
    throw new ValidationError(`The file has ${table.rows.length} rows; the limit is ${MAX_ROWS}`);
  }
  return table;
}

const norm = (s: string) => toKey(s, "");

/** JSONata path for a column; backticks for headers that aren't plain identifiers. */
function columnRef(header: string): string | null {
  if (header.includes("`")) return null;
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(header) ? `row.${header}` : `row.\`${header}\``;
}

/** Matches headers to fields by key or name, ignoring case and punctuation. */
export function suggestImportMapping(headers: string[], fields: FieldDef[]): string {
  const lines: string[] = [];
  const used = new Set<string>();
  for (const f of fields) {
    if (f.kind === "relation") continue;
    const header = headers.find(
      (h) => !used.has(h) && (norm(h) === f.key || norm(h) === norm(f.name)),
    );
    const ref = header ? columnRef(header) : null;
    if (!header || !ref) continue;
    used.add(header);
    lines.push(`  "${f.key}": ${ref}`);
  }
  return lines.length ? `{\n${lines.join(",\n")}\n}` : "{\n}";
}

export async function inspectImportFile(
  scope: WorkspaceScope,
  input: { typeId: string; file: string },
) {
  const fields = await loadFields(scope, input.typeId);
  const table = readFile(input.file);
  const suggestedMapping = suggestImportMapping(table.headers, fields);
  const mapped = new Set([...suggestedMapping.matchAll(/^ {2}"([^"]+)":/gm)].map((m) => m[1]));
  const match = fields.find(
    (f) => (f.kind === "externalRef" || f.kind === "url") && mapped.has(f.key),
  );
  return {
    headers: table.headers,
    rows: table.rows.length,
    sample: table.rows.slice(0, 5),
    suggestedMapping,
    suggestedMatchField: match?.key ?? null,
  };
}

// ---------- Planning rows ----------

/** Cell text → field values: numbers, dates, choices by label; empty cells are dropped. */
export function coerceImported(
  fields: FieldDef[],
  data: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (isEmptyValue(value) || (typeof value === "string" && !value.trim())) continue;
    const field = fields.find((f) => f.key === key);
    if (field && typeof value === "string" && !TEXT_KINDS.has(field.kind)) {
      const parsed = kindOf(field).fromText(value, field);
      // Unparseable text is kept so the record saves with an issue instead of losing it.
      out[key] = parsed.ok ? parsed.value : value;
    } else if (field?.kind === "multiSelect" && Array.isArray(value)) {
      // Lists of labels (e.g. from an API) → choice keys, item by item.
      out[key] = [
        ...new Set(
          value.map((item) => {
            if (typeof item !== "string") return item;
            const parsed = kindOf(field).fromText(item, field);
            return parsed.ok ? (parsed.value as string[])[0] : item;
          }),
        ),
      ];
    } else out[key] = value;
  }
  return normalizeRecordData(fields, out);
}

/** Comparable text for a match value (externalRefs compare by id). */
function matchValue(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "object" && !Array.isArray(value) && "id" in value) {
    return String((value as { id: unknown }).id);
  }
  return typeof value === "string" ? value.trim() : JSON.stringify(value);
}

/** Existing records of the type by their match value. */
async function matchIndex(
  scope: WorkspaceScope,
  typeId: string,
  matchField: string | null,
): Promise<Map<string, { id: string; data: Record<string, unknown> }>> {
  const index = new Map<string, { id: string; data: Record<string, unknown> }>();
  if (!matchField) return index;
  const r = schema.records;
  const rows = await scope.db
    .select({ id: r.id, data: r.data })
    .from(r)
    .where(
      scope.where(r, eq(r.typeId, typeId), isNull(r.deletedAt), sql`${r.data} ? ${matchField}`),
    );
  for (const row of rows) {
    const v = matchValue(row.data[matchField]);
    if (v !== null && !index.has(v)) index.set(v, row);
  }
  return index;
}

/** Deep equality that ignores object key order (jsonb reorders keys). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((v, i) => sameValue(v, bb[i]));
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return (
    ka.length === kb.length &&
    ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  );
}

type PlannedRow = ImportPreviewRow & { patch: Record<string, unknown> };

async function planRow(
  config: ImporterConfig,
  fields: FieldDef[],
  index: Map<string, { id: string; data: Record<string, unknown> }>,
  row: Record<string, string>,
  i: number,
  file: string | null,
): Promise<PlannedRow> {
  const base = { row: i + 1, recordId: null, issues: [], data: {}, patch: {} };
  let mapped: unknown;
  try {
    mapped = await evaluateMapping(config.mapping, { row, index: i, file });
  } catch (e) {
    return { ...base, action: "error", error: (e as Error).message };
  }
  if (!mapped || typeof mapped !== "object" || Array.isArray(mapped)) {
    return { ...base, action: "error", error: "The mapping must produce an object" };
  }
  const known = new Set(fields.map((f) => f.key));
  const data = coerceImported(
    fields,
    Object.fromEntries(Object.entries(mapped).filter(([k]) => known.has(k))),
  );
  const issues = validateRecordData(fields, data);
  const key = config.matchField ? matchValue(data[config.matchField]) : null;
  const existing = key !== null ? index.get(key) : undefined;
  if (!existing) {
    return { ...base, data, issues, action: "create", error: null, patch: data };
  }
  const patch = Object.fromEntries(
    Object.entries(data).filter(([k, v]) => !sameValue(existing.data[k], v)),
  );
  return {
    ...base,
    data,
    issues,
    recordId: existing.id,
    action: Object.keys(patch).length ? "update" : "unchanged",
    error: null,
    patch,
  };
}

export async function previewImport(
  scope: WorkspaceScope,
  input: ImporterConfig & { file: string; limit?: number },
): Promise<{ rows: ImportPreviewRow[]; total: number }> {
  const fields = await checkConfig(scope, input);
  const table = readFile(input.file);
  const index = await matchIndex(scope, input.typeId, input.matchField ?? null);
  const rows: ImportPreviewRow[] = [];
  for (const [i, row] of table.rows.slice(0, input.limit ?? 20).entries()) {
    const { patch: _patch, ...planned } = await planRow(input, fields, index, row, i, null);
    rows.push(planned);
  }
  return { rows, total: table.rows.length };
}

// ---------- Running ----------

export async function startImport(
  scope: WorkspaceScope,
  input: { id: string; file: string; filename?: string | null },
  deps: { jobs?: JobRuntime },
): Promise<ImportRun> {
  const importer = await requireImporter(scope, input.id);
  const table = readFile(input.file);
  const run = await scope.insert(schema.importRuns, {
    importerId: importer.id,
    filename: input.filename ?? null,
    total: table.rows.length,
    input: input.file,
  });
  if (deps.jobs) {
    await deps.jobs.send(IMPORT_JOB, { workspaceId: scope.workspaceId, runId: run.id });
  } else {
    await runImport(scope, run.id);
  }
  return getImportRun(scope, run.id);
}

export async function runImport(scope: WorkspaceScope, runId: string): Promise<void> {
  const run = await scope.findById(schema.importRuns, runId);
  if (!run || run.status === "done" || run.input === null) return;
  await scope.update(schema.importRuns, runId, { status: "running" });
  const counts = { created: 0, updated: 0, unchanged: 0, failed: 0, invalid: 0 };
  const errors: { row: number; message: string }[] = [];
  const fail = (row: number, message: string) => {
    counts.failed++;
    if (errors.length < MAX_ERRORS) errors.push({ row, message });
  };
  try {
    const importer = await requireImporter(scope, run.importerId);
    const fields = await loadFields(scope, importer.typeId);
    const table = readFile(run.input);
    const index = await matchIndex(scope, importer.typeId, importer.matchField);
    for (const [i, row] of table.rows.entries()) {
      const plan = await planRow(importer, fields, index, row, i, run.filename);
      try {
        if (plan.action === "error") {
          fail(plan.row, plan.error ?? "Mapping failed");
          continue;
        }
        if (plan.action === "unchanged") counts.unchanged++;
        else if (plan.action === "update") {
          const record = await updateRecord(scope, plan.recordId!, plan.patch);
          if (!record.valid) counts.invalid++;
          counts.updated++;
        } else {
          const record = await createRecord(scope, {
            typeId: importer.typeId,
            data: plan.data,
            source: { kind: "import", importerId: importer.id, runId, row: plan.row },
          });
          if (!record.valid) counts.invalid++;
          counts.created++;
          // Later rows with the same match value update this record instead of duplicating it.
          const key = importer.matchField ? matchValue(plan.data[importer.matchField]) : null;
          if (key !== null) index.set(key, { id: record.id, data: record.data });
        }
      } catch (e) {
        fail(plan.row, (e as Error).message);
      }
      if (i % 200 === 199) await scope.update(schema.importRuns, runId, { ...counts, errors });
    }
    await scope.update(schema.importRuns, runId, {
      ...counts,
      errors,
      status: "done",
      input: null,
      finishedAt: new Date(),
    });
  } catch (e) {
    await scope.update(schema.importRuns, runId, {
      ...counts,
      errors,
      status: "failed",
      error: (e as Error).message,
      input: null,
      finishedAt: new Date(),
    });
  }
}

export async function listImportRuns(scope: WorkspaceScope, importerId: string) {
  await requireImporter(scope, importerId);
  const rows = await scope.findMany(schema.importRuns, {
    where: eq(schema.importRuns.importerId, importerId),
    orderBy: desc(schema.importRuns.createdAt),
    limit: 50,
  });
  return rows.map(toRun);
}

export async function getImportRun(scope: WorkspaceScope, id: string): Promise<ImportRun> {
  const row = await scope.findById(schema.importRuns, id);
  if (!row) throw new NotFoundError("Import run not found");
  return toRun(row);
}

export function importJob(scopeFor: (workspaceId: string) => WorkspaceScope) {
  return defineJob<{ workspaceId: string; runId: string }, { ok: boolean }>({
    name: IMPORT_JOB,
    retryLimit: 0,
    handler: async (job) => {
      await runImport(scopeFor(job.data.workspaceId), job.data.runId);
      return { ok: true };
    },
  });
}
