/**
 * User-declared types (ADR 0004): a field list stored as data, a generated JSON Schema for
 * validation and a generated SQL view per type. Traits are copied in on create.
 */
import type { TypeDef } from "@scrapbook/contract";
import { type Database, schema } from "@scrapbook/db";
import {
  type FieldDef,
  type FieldListInput,
  LIST_FIELD,
  type TypeSettings,
  convertValue,
  dropTypeViewStatement,
  newFieldId,
  toKey,
  typeViewStatements,
  workspaceSchemaName,
} from "@scrapbook/fields";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";

import { syncFieldIndexes } from "./field-indexes";
import { parseFieldList } from "./field-list";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { defineJob, type JobRuntime } from "./jobs";
import { revalidateType } from "./records";
import type { WorkspaceScope } from "./scope";
import type { Workspace } from "./workspaces";

type TypeRow = typeof schema.typeDefs.$inferSelect;

export type FieldChange = {
  fieldId: string;
  fieldKey: string;
  change: "added" | "removed" | "renamed" | "kindChanged" | "optionsChanged";
  from?: string;
  to?: string;
};

export type TypeMigration = {
  workspaceId: string;
  typeId: string;
  renames: { from: string; to: string; kind: FieldDef["kind"] }[];
  conversions: { from: FieldDef; to: FieldDef }[];
};

function sqlViewName(workspace: Workspace, key: string) {
  return `${workspaceSchemaName(workspace.key)}.${key}`;
}

function toTypeDef(
  row: TypeRow,
  workspace: Workspace,
  counts?: { total: number; invalid: number },
): TypeDef {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    icon: row.icon,
    version: row.version,
    fields: row.fields as FieldDef[],
    settings: row.settings as TypeSettings,
    recordCount: counts?.total ?? 0,
    invalidCount: counts?.invalid ?? 0,
    sqlView: sqlViewName(workspace, row.key),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function countsByType(scope: WorkspaceScope, typeIds?: string[]) {
  const r = schema.records;
  const rows = await scope.db
    .select({
      typeId: r.typeId,
      total: sql<number>`count(*)::int`,
      invalid: sql<number>`(count(*) filter (where not ${r.valid}))::int`,
    })
    .from(r)
    .where(scope.where(r, isNull(r.deletedAt), typeIds ? inArray(r.typeId, typeIds) : undefined))
    .groupBy(r.typeId);
  return new Map(rows.map((x) => [x.typeId, { total: x.total, invalid: x.invalid }]));
}

async function requireTypeRow(scope: WorkspaceScope, id: string): Promise<TypeRow> {
  const row = await scope.findById(schema.typeDefs, id);
  if (!row) throw new NotFoundError("Type not found");
  return row;
}

/** (Re)creates `ws_<workspace>.<type>` and the fields' indexes from the current field list. */
export async function syncTypeView(scope: WorkspaceScope, workspace: Workspace, row: TypeRow) {
  const statements = typeViewStatements(workspace.key, row.key, row.id, row.fields as FieldDef[]);
  await scope.db.transaction(async (tx) => {
    for (const s of statements) await tx.execute(sql.raw(s));
    await syncFieldIndexes(tx as unknown as Database, row.id, row.fields as FieldDef[]);
  });
}

/** Parses a field list, and checks relation targets belong to this workspace. */
async function checkFields(
  scope: WorkspaceScope,
  fields: unknown[],
  selfId?: string,
): Promise<FieldDef[]> {
  const parsed = { data: parseFieldList(fields) };
  const targets = [
    ...new Set(
      parsed.data
        .flatMap((f) => (f.kind === "relation" ? [f.options.targetTypeId] : []))
        .filter((id) => id !== selfId),
    ),
  ];
  if (targets.length) {
    const found = await scope.findMany(schema.typeDefs, {
      where: inArray(schema.typeDefs.id, targets),
    });
    if (found.length !== targets.length)
      throw new ValidationError("A relation points to an unknown type");
  }
  return parsed.data;
}

export async function listTypes(scope: WorkspaceScope, workspace: Workspace): Promise<TypeDef[]> {
  const rows = await scope.findMany(schema.typeDefs, { orderBy: asc(schema.typeDefs.name) });
  const counts = await countsByType(scope);
  return rows.map((row) => toTypeDef(row, workspace, counts.get(row.id)));
}

export async function getType(
  scope: WorkspaceScope,
  workspace: Workspace,
  id: string,
): Promise<TypeDef> {
  const row = await requireTypeRow(scope, id);
  const counts = await countsByType(scope, [id]);
  return toTypeDef(row, workspace, counts.get(id));
}

/** `base`, or with `search` the first of `base`, `base_2`, `base_3`… that no type has. */
async function freeKey(scope: WorkspaceScope, base: string, search: boolean): Promise<string> {
  if (!search) return base;
  const taken = new Set((await scope.findMany(schema.typeDefs)).map((t) => t.key));
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base.slice(0, 36)}_${n}`;
  return key;
}

/** Creates a type. One set to be a list (ADR 0043) gets a single text field if none are given. */
export async function createType(
  scope: WorkspaceScope,
  workspace: Workspace,
  input: {
    name: string;
    key?: string;
    icon?: string | null;
    settings?: TypeSettings;
    traitIds?: string[];
    fields?: FieldListInput;
  },
): Promise<TypeDef> {
  const isList = !!input.settings?.list;
  // A list is made from just a name, so its key steps aside for one that's taken.
  const key =
    input.key ?? (await freeKey(scope, toKey(input.name, isList ? "list" : "type"), isList));
  const clash = await scope.findMany(schema.typeDefs, { where: eq(schema.typeDefs.key, key) });
  if (clash.length) throw new ConflictError(`A type with key "${key}" already exists`);

  // Copy-on-create: trait fields first, with provenance and fresh ids.
  const traitIds = input.traitIds ?? [];
  const traits = traitIds.length
    ? await scope.findMany(schema.traits, { where: inArray(schema.traits.id, traitIds) })
    : [];
  if (traits.length !== new Set(traitIds).size) throw new NotFoundError("Trait not found");
  const copied: FieldDef[] = traitIds.flatMap((tid) => {
    const t = traits.find((x) => x.id === tid)!;
    return (t.fields as FieldDef[]).map((f) => ({
      ...f,
      id: newFieldId(),
      trait: { id: t.id, version: t.version, fieldId: f.id },
    }));
  });
  const seen = new Map<string, string>();
  for (const tid of traitIds) {
    const t = traits.find((x) => x.id === tid)!;
    for (const f of t.fields as FieldDef[]) {
      const other = seen.get(f.key);
      if (other && other !== t.name) {
        throw new ValidationError(
          `Traits "${other}" and "${t.name}" both have a field with key "${f.key}"`,
          [{ field: f.key, message: `Also in trait "${other}"` }],
        );
      }
      seen.set(f.key, t.name);
    }
  }
  for (const f of input.fields ?? []) {
    const trait = seen.get(f.key);
    if (trait) {
      throw new ValidationError(
        `Field "${f.name}" has key "${f.key}", which trait "${trait}" also has`,
        [{ field: f.key, message: `Also in trait "${trait}"` }],
      );
    }
  }
  const given = [...copied, ...(input.fields ?? [])];
  const plainList = isList && !given.length;
  const fields = await checkFields(scope, plainList ? [LIST_FIELD] : given);

  const row = await scope.insert(schema.typeDefs, {
    key,
    name: input.name,
    icon: input.icon ?? null,
    fields,
    // Named outright, so fields added later (in any order) don't change what the list shows.
    settings: { ...input.settings, ...(plainList ? { titleField: LIST_FIELD.key } : {}) },
  });
  await syncTypeView(scope, workspace, row);
  return toTypeDef(row, workspace);
}

/** JSON with sorted keys: JSONB doesn't keep key order, so plain stringify can't compare. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

/** Field-by-field diff, matched on field id. */
export function diffFields(before: FieldDef[], after: FieldDef[]): FieldChange[] {
  const changes: FieldChange[] = [];
  const old = new Map(before.map((f) => [f.id, f]));
  const next = new Set(after.map((f) => f.id));
  for (const f of after) {
    const o = old.get(f.id);
    if (!o) {
      changes.push({ fieldId: f.id, fieldKey: f.key, change: "added" });
      continue;
    }
    if (o.key !== f.key)
      changes.push({ fieldId: f.id, fieldKey: f.key, change: "renamed", from: o.key, to: f.key });
    if (o.kind !== f.kind) {
      changes.push({
        fieldId: f.id,
        fieldKey: f.key,
        change: "kindChanged",
        from: o.kind,
        to: f.kind,
      });
    } else if (stable(o.options) !== stable(f.options) || !!o.required !== !!f.required) {
      changes.push({ fieldId: f.id, fieldKey: f.key, change: "optionsChanged" });
    }
  }
  for (const o of before) {
    if (!next.has(o.id)) changes.push({ fieldId: o.id, fieldKey: o.key, change: "removed" });
  }
  return changes;
}

export const TYPE_MIGRATE_JOB = "types.migrate";

/**
 * Applies a type change to existing records: key renames move JSONB keys (and link field
 * keys), kind changes run values through the converter, then everything is revalidated.
 * Values that fail to convert are kept as-is, which flags the record as needing fixing.
 */
export async function migrateTypeRecords(scope: WorkspaceScope, m: TypeMigration) {
  const r = schema.records;
  await scope.transaction(async (tx) => {
    for (const { from, to, kind } of m.renames) {
      if (kind === "relation") {
        await tx.db
          .update(schema.links)
          .set({ fieldKey: to })
          .where(
            tx.where(
              schema.links,
              eq(schema.links.fieldKey, from),
              inArray(
                schema.links.fromId,
                tx.db
                  .select({ id: r.id })
                  .from(r)
                  .where(tx.where(r, eq(r.typeId, m.typeId))),
              ),
            ),
          );
        continue;
      }
      // Two-step move so swapped keys (a↔b) don't clobber each other.
      await tx.db
        .update(r)
        .set({
          data: sql`(${r.data} - ${from}) || jsonb_build_object(${`__mv_${to}`}::text, ${r.data}->${from})`,
        })
        .where(tx.where(r, eq(r.typeId, m.typeId), sql`${r.data} ? ${from}`));
    }
    for (const { to } of m.renames) {
      await tx.db
        .update(r)
        .set({
          data: sql`(${r.data} - ${`__mv_${to}`}::text) || jsonb_build_object(${to}::text, ${r.data}->${`__mv_${to}`}::text)`,
        })
        .where(tx.where(r, eq(r.typeId, m.typeId), sql`${r.data} ? ${`__mv_${to}`}::text`));
    }
    for (const { from, to } of m.conversions) {
      const rows = await tx.findMany(r, {
        where: and(eq(r.typeId, m.typeId), sql`${r.data} ? ${to.key}`),
      });
      for (const row of rows) {
        const result = convertValue(row.data[to.key], from, to);
        if (!result.ok) continue; // kept as-is → flagged by revalidation
        const data = { ...row.data };
        if (result.value === undefined) delete data[to.key];
        else data[to.key] = result.value;
        await tx.update(r, row.id, { data });
      }
    }
  });
  return revalidateType(scope, m.typeId);
}

export function typeMigrationJob(scopeFor: (workspaceId: string) => WorkspaceScope) {
  return defineJob<TypeMigration & { workspaceId: string }, { total: number; invalid: number }>({
    name: TYPE_MIGRATE_JOB,
    retryLimit: 2,
    handler: async (job) => migrateTypeRecords(scopeFor(job.data.workspaceId), job.data),
  });
}

/**
 * Replaces a type's field list. With `jobs`, record migration runs in the background and
 * the job id is returned; without, it runs inline (tests, scripts).
 */
export async function updateType(
  scope: WorkspaceScope,
  workspace: Workspace,
  input: {
    id: string;
    name: string;
    icon?: string | null;
    settings?: TypeSettings;
    fields: FieldListInput;
  },
  jobs?: JobRuntime,
): Promise<{ type: TypeDef; changes: FieldChange[]; jobId: string | null }> {
  const current = await requireTypeRow(scope, input.id);
  const before = current.fields as FieldDef[];
  const fields = await checkFields(scope, input.fields, input.id);
  const changes = diffFields(before, fields);

  const beforeById = new Map(before.map((f) => [f.id, f]));
  const migration: TypeMigration = {
    workspaceId: scope.workspaceId,
    typeId: current.id,
    renames: changes
      .filter((c) => c.change === "renamed")
      .map((c) => ({ from: c.from!, to: c.to!, kind: beforeById.get(c.fieldId)!.kind })),
    conversions: changes
      .filter((c) => c.change === "kindChanged")
      .map((c) => ({
        from: { ...beforeById.get(c.fieldId)!, key: c.fieldKey },
        to: fields.find((f) => f.id === c.fieldId)!,
      })),
  };
  const fieldsChanged = changes.length > 0;
  // Replaced as a whole when given: a setting left out is off again.
  const settings = input.settings ?? (current.settings as TypeSettings);
  const settingsChanged = stable(settings) !== stable(current.settings);

  const row = await scope.update(schema.typeDefs, current.id, {
    name: input.name,
    icon: input.icon === undefined ? current.icon : input.icon,
    settings,
    fields,
    version: fieldsChanged || settingsChanged ? current.version + 1 : current.version,
  });
  await syncTypeView(scope, workspace, row!);

  let jobId: string | null = null;
  if (fieldsChanged || settingsChanged) {
    if (jobs) jobId = await jobs.send(TYPE_MIGRATE_JOB, migration);
    else await migrateTypeRecords(scope, migration);
  }
  return { type: await getType(scope, workspace, current.id), changes, jobId };
}

/** Dry run of converting one field's existing values to another kind. */
export async function previewKindChange(
  scope: WorkspaceScope,
  typeId: string,
  fieldId: string,
  toField: FieldDef,
) {
  const row = await requireTypeRow(scope, typeId);
  const from = (row.fields as FieldDef[]).find((f) => f.id === fieldId);
  if (!from) throw new NotFoundError("Field not found");
  const r = schema.records;
  const rows = await scope.findMany(r, {
    where: and(eq(r.typeId, typeId), isNull(r.deletedAt), sql`${r.data} ? ${from.key}`),
  });
  let converted = 0;
  const samples: { recordId: string; from: unknown; to: unknown; ok: boolean }[] = [];
  for (const rec of rows) {
    const result = convertValue(rec.data[from.key], from, toField);
    if (result.ok) converted++;
    if (samples.length < 10 && (!result.ok || samples.filter((s) => s.ok).length < 5)) {
      samples.push({
        recordId: rec.id,
        from: rec.data[from.key],
        to: result.ok ? result.value : null,
        ok: result.ok,
      });
    }
  }
  return { total: rows.length, converted, failed: rows.length - converted, samples };
}

/** A type with live records is only deleted when asked to take them along (`withRecords`). */
export async function deleteType(
  scope: WorkspaceScope,
  workspace: Workspace,
  id: string,
  { withRecords = false }: { withRecords?: boolean } = {},
): Promise<boolean> {
  const row = await requireTypeRow(scope, id);
  const counts = await countsByType(scope, [id]);
  if (!withRecords && (counts.get(id)?.total ?? 0) > 0) {
    throw new ConflictError("This type still has records; delete or move them first");
  }
  const referenced = (await scope.findMany(schema.typeDefs)).find(
    (t) =>
      t.id !== id &&
      (t.fields as FieldDef[]).some((f) => f.kind === "relation" && f.options.targetTypeId === id),
  );
  if (referenced) throw new ConflictError(`"${referenced.name}" has a relation to this type`);
  await scope.db.execute(sql.raw(dropTypeViewStatement(workspace.key, row.key)));
  await syncFieldIndexes(scope.db, id, []);
  // Records (soft-deleted ones too) reference the type; remove them with it.
  await scope.db
    .delete(schema.records)
    .where(scope.where(schema.records, eq(schema.records.typeId, id)));
  return scope.delete(schema.typeDefs, id);
}
