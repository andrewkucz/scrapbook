/**
 * Saved views (ADR 0021). A view is a kind plus a config that binds fields by id; it holds
 * no records of its own. Configs are checked against the type's fields on save; a later
 * field change can still break one, which `issues` reports instead of failing the read.
 */
import type { RecordItem, View } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import type { FieldDef } from "@scrapbook/fields";
import {
  type ViewConfig,
  type ViewKind,
  viewConfigSchema,
  viewIssues,
  viewKindSchema,
} from "@scrapbook/fields/views";
import { and, asc, eq, inArray, isNull, max, sql } from "drizzle-orm";

import { NotFoundError, ValidationError } from "./errors";
import { getRecord, updateRecord } from "./records";
import type { WorkspaceScope } from "./scope";

type ViewRow = typeof schema.views.$inferSelect;

async function typeFields(scope: WorkspaceScope, typeId: string): Promise<FieldDef[]> {
  const type = await scope.findById(schema.typeDefs, typeId);
  if (!type) throw new NotFoundError("Type not found");
  return type.fields as FieldDef[];
}

function toView(row: ViewRow, fields: FieldDef[]): View {
  const kind = viewKindSchema.catch("table").parse(row.kind);
  const config = viewConfigSchema.catch({}).parse(row.config);
  return {
    id: row.id,
    typeId: row.typeId!,
    kind,
    name: row.name,
    config,
    position: row.position,
    issues: viewIssues(kind, config, fields),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listViews(scope: WorkspaceScope, typeId: string): Promise<View[]> {
  const fields = await typeFields(scope, typeId);
  const rows = await scope.findMany(schema.views, {
    where: eq(schema.views.typeId, typeId),
    orderBy: [asc(schema.views.position), asc(schema.views.createdAt)],
  });
  return rows.map((r) => toView(r, fields));
}

export async function getView(scope: WorkspaceScope, id: string): Promise<View> {
  const row = await scope.findById(schema.views, id);
  if (!row?.typeId) throw new NotFoundError("View not found");
  return toView(row, await typeFields(scope, row.typeId));
}

type ViewInput = { name: string; kind: ViewKind; config: ViewConfig };

function checkConfig(input: ViewInput, fields: FieldDef[]) {
  const issues = viewIssues(input.kind, input.config, fields);
  if (issues.length) {
    throw new ValidationError(
      issues[0]!,
      issues.map((message) => ({ field: "config", message })),
    );
  }
}

export async function createView(
  scope: WorkspaceScope,
  input: ViewInput & { typeId: string },
): Promise<View> {
  const fields = await typeFields(scope, input.typeId);
  checkConfig(input, fields);
  const [last] = await scope.db
    .select({ p: max(schema.views.position) })
    .from(schema.views)
    .where(scope.where(schema.views, eq(schema.views.typeId, input.typeId)));
  const row = await scope.insert(schema.views, {
    typeId: input.typeId,
    kind: input.kind,
    name: input.name.trim(),
    config: input.config,
    position: (last?.p ?? -1) + 1,
  });
  return toView(row, fields);
}

export async function updateView(
  scope: WorkspaceScope,
  id: string,
  input: ViewInput,
): Promise<View> {
  const row = await scope.findById(schema.views, id);
  if (!row?.typeId) throw new NotFoundError("View not found");
  const fields = await typeFields(scope, row.typeId);
  checkConfig(input, fields);
  const updated = await scope.update(schema.views, id, {
    kind: input.kind,
    name: input.name.trim(),
    config: input.config,
    updatedAt: new Date(),
  });
  return toView(updated!, fields);
}

export async function deleteView(scope: WorkspaceScope, id: string): Promise<boolean> {
  if (!(await scope.delete(schema.views, id))) throw new NotFoundError("View not found");
  return true;
}

export async function reorderViews(
  scope: WorkspaceScope,
  typeId: string,
  ids: string[],
): Promise<View[]> {
  const rows = await scope.findMany(schema.views, { where: eq(schema.views.typeId, typeId) });
  const known = new Set(rows.map((r) => r.id));
  const order = ids.filter((id) => known.has(id));
  // Views missing from `ids` keep their relative order after the listed ones.
  for (const r of rows.toSorted((a, b) => a.position - b.position)) {
    if (!order.includes(r.id)) order.push(r.id);
  }
  await scope.transaction(async (tx) => {
    for (const [position, id] of order.entries()) await tx.update(schema.views, id, { position });
  });
  return listViews(scope, typeId);
}

/**
 * The whole ranked order after `ids` were put in a new order. Records that aren't in `ids`
 * (a filtered view doesn't show them) stay after the same number of them; a newly ranked one
 * goes right after the record it was dropped behind.
 */
export function mergeRankedOrder(current: string[], ids: string[]): string[] {
  const given = new Set(ids);
  const others: string[][] = [[]];
  for (const id of current) {
    if (given.has(id)) others.push([]);
    else others.at(-1)!.push(id);
  }
  const wasRanked = new Set(current);
  const out = [...others[0]!];
  let passed = 0;
  for (const id of ids) {
    out.push(id);
    if (wasRanked.has(id)) out.push(...others[++passed]!);
  }
  return out;
}

/**
 * Puts `ids` in this order in a rank field, and numbers all ranked records 1…n. Each changed record goes through `updateRecord`
 * (validation, title, `updated_at`); unchanged ones are skipped. Returns before/after pairs
 * so callers can fire triggers.
 */
export async function rankRecords(
  scope: WorkspaceScope,
  input: { typeId: string; field: string; ids: string[] },
): Promise<{ before: RecordItem; after: RecordItem }[]> {
  const fields = await typeFields(scope, input.typeId);
  const field = fields.find((f) => f.key === input.field);
  if (!field || field.kind !== "rank") {
    throw new ValidationError(`"${input.field}" is not a rank field of this type`, [
      { field: "field", message: "Not a rank field" },
    ]);
  }
  if (new Set(input.ids).size !== input.ids.length) {
    throw new ValidationError("Each record can appear once");
  }
  const rows = await scope.findMany(schema.records, {
    where: and(
      inArray(schema.records.id, input.ids),
      eq(schema.records.typeId, input.typeId),
      isNull(schema.records.deletedAt),
    ),
  });
  if (rows.length !== input.ids.length) {
    throw new ValidationError("Some records aren't of this type or no longer exist");
  }
  const ranked = await scope.findMany(schema.records, {
    where: and(
      eq(schema.records.typeId, input.typeId),
      isNull(schema.records.deletedAt),
      sql`jsonb_typeof(${schema.records.data}->${field.key}::text) = 'number'`,
    ),
  });
  const rankOf = (r: (typeof ranked)[number]) => r.data[field.key] as number;
  ranked.sort((a, b) => rankOf(a) - rankOf(b) || (a.title ?? "").localeCompare(b.title ?? ""));
  const order = mergeRankedOrder(
    ranked.map((r) => r.id),
    input.ids,
  );
  const byId = new Map([...ranked, ...rows].map((r) => [r.id, r]));
  const changed: { before: RecordItem; after: RecordItem }[] = [];
  for (const [i, id] of order.entries()) {
    const rank = i + 1;
    if (byId.get(id)!.data[field.key] === rank) continue;
    const before = await getRecord(scope, id);
    const after = await updateRecord(scope, id, { [field.key]: rank });
    changed.push({ before, after });
  }
  return changed;
}
