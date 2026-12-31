/**
 * Records (ADR 0004): JSONB keyed by field key, validated leniently against the type's
 * generated JSON Schema. Relation values live in `links`, external refs are mirrored into
 * `external_refs` for dedupe. Everything goes through a `WorkspaceScope`.
 */
import type { RecordItem, RecordRef } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import {
  type FieldDef,
  type Filter,
  KEY_PATTERN,
  type RecordData,
  type RecordIssue,
  type TypeSettings,
  isFileId,
  normalizeRecordData,
  quoteLiteral,
  titleFieldOf,
  kindOf,
  validateRecordData,
} from "@scrapbook/fields";
import { type SQL, and, asc, desc, eq, ilike, inArray, isNull, ne, sql } from "drizzle-orm";

import { NotFoundError, ValidationError } from "./errors";
import { filesById } from "./files";
import { containsPattern, filterConditions } from "./filters";
import type { WorkspaceScope } from "./scope";

type RecordRow = typeof schema.records.$inferSelect;
type TypeRow = typeof schema.typeDefs.$inferSelect;

export type LoadedType = {
  id: string;
  version: number;
  fields: FieldDef[];
  settings: TypeSettings;
};

export function loadedType(row: TypeRow): LoadedType {
  return {
    id: row.id,
    version: row.version,
    fields: row.fields as FieldDef[],
    settings: row.settings as TypeSettings,
  };
}

async function requireType(scope: WorkspaceScope, typeId: string): Promise<LoadedType> {
  const row = await scope.findById(schema.typeDefs, typeId);
  if (!row) throw new NotFoundError("Type not found");
  return loadedType(row);
}

const relationFields = (type: LoadedType | null) =>
  (type?.fields ?? []).filter(
    (f): f is Extract<FieldDef, { kind: "relation" }> => f.kind === "relation",
  );

function idList(value: unknown): string[] {
  if (value === null || value === undefined || value === "") return [];
  const list = Array.isArray(value) ? value : [value];
  return [...new Set(list.filter((v): v is string => typeof v === "string" && v.length > 0))];
}

/** Title from the type's title field (or common keys for untyped records). */
export function deriveTitle(type: LoadedType | null, data: RecordData): string | null {
  const field = type ? titleFieldOf(type.fields, type.settings) : undefined;
  const raw = field ? data[field.key] : (data.title ?? data.name ?? data.url);
  if (raw === undefined || raw === null || raw === "") return null;
  const text = field
    ? kindOf(field).toText(raw, field)
    : typeof raw === "string"
      ? raw
      : JSON.stringify(raw);
  return text ? text.slice(0, 500) : null;
}

/** Current link targets per relation field key, for one or many records. */
async function linksFor(
  scope: WorkspaceScope,
  recordIds: string[],
): Promise<Map<string, Map<string, RecordRef[]>>> {
  const out = new Map<string, Map<string, RecordRef[]>>();
  if (recordIds.length === 0) return out;
  const rows = await scope.db
    .select({
      fromId: schema.links.fromId,
      fieldKey: schema.links.fieldKey,
      id: schema.records.id,
      title: schema.records.title,
      typeId: schema.records.typeId,
    })
    .from(schema.links)
    .innerJoin(schema.records, eq(schema.records.id, schema.links.toId))
    .where(
      and(
        scope.where(schema.links, inArray(schema.links.fromId, recordIds)),
        isNull(schema.records.deletedAt),
      ),
    )
    .orderBy(asc(schema.links.position));
  for (const r of rows) {
    const byField = out.get(r.fromId) ?? new Map<string, RecordRef[]>();
    const list = byField.get(r.fieldKey) ?? [];
    list.push({ id: r.id, title: r.title, typeId: r.typeId });
    byField.set(r.fieldKey, list);
    out.set(r.fromId, byField);
  }
  return out;
}

type ExternalRefItem = RecordItem["externalRefs"][number];

async function refsFor(
  scope: WorkspaceScope,
  recordIds: string[],
): Promise<Map<string, ExternalRefItem[]>> {
  const out = new Map<string, ExternalRefItem[]>();
  if (recordIds.length === 0) return out;
  const rows = await scope.findMany(schema.externalRefs, {
    where: inArray(schema.externalRefs.recordId, recordIds),
    orderBy: asc(schema.externalRefs.createdAt),
  });
  for (const r of rows) {
    const list = out.get(r.recordId) ?? [];
    list.push({
      provider: r.provider,
      externalId: r.externalId,
      url: r.url,
      origin: r.origin === "action" ? "action" : "field",
    });
    out.set(r.recordId, list);
  }
  return out;
}

function toItem(
  row: RecordRow,
  type: LoadedType | null,
  links?: Map<string, RecordRef[]>,
  externalRefs: ExternalRefItem[] = [],
): RecordItem {
  const data: RecordData = { ...row.data };
  const relations: Record<string, RecordRef[]> = {};
  for (const f of relationFields(type)) {
    const refs = links?.get(f.key) ?? [];
    relations[f.key] = refs;
    data[f.key] = refs.map((r) => r.id);
  }
  return {
    id: row.id,
    typeId: row.typeId,
    title: row.title,
    data,
    valid: row.valid,
    issues: (row.issues ?? []) as RecordIssue[],
    relations,
    externalRefs,
    ...(row.position === null ? {} : { position: row.position }),
    ...(Array.isArray(row.source?.enrichment)
      ? { enrichment: row.source.enrichment as RecordItem["enrichment"] }
      : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Checks link targets: they must exist in this workspace and be of the field's target type.
 * Bad ids are dropped (a link to nothing can't be stored) and reported as issues.
 */
async function checkLinks(
  scope: WorkspaceScope,
  type: LoadedType,
  wanted: Map<string, string[]>,
): Promise<{ links: Map<string, string[]>; issues: RecordIssue[] }> {
  const all = [...new Set([...wanted.values()].flat())];
  const found = all.length
    ? await scope.findMany(schema.records, {
        where: and(inArray(schema.records.id, all), isNull(schema.records.deletedAt)),
      })
    : [];
  const typeOf = new Map(found.map((r) => [r.id, r.typeId]));
  const issues: RecordIssue[] = [];
  const links = new Map<string, string[]>();
  for (const f of relationFields(type)) {
    const ids = wanted.get(f.key);
    if (!ids) continue;
    const ok = ids.filter((id) => typeOf.has(id) && typeOf.get(id) === f.options.targetTypeId);
    if (ok.length !== ids.length) {
      issues.push({
        field: f.key,
        message: `${f.name} links to records that don't exist or have the wrong type`,
      });
    }
    links.set(f.key, ok);
  }
  return { links, issues };
}

/** Flags external refs that another record in the workspace already claims. */
async function checkExternalRefs(
  scope: WorkspaceScope,
  type: LoadedType | null,
  data: RecordData,
  recordId: string | null,
): Promise<RecordIssue[]> {
  const issues: RecordIssue[] = [];
  for (const f of type?.fields ?? []) {
    if (f.kind !== "externalRef") continue;
    const v = data[f.key] as { provider?: unknown; id?: unknown } | undefined;
    if (!v || typeof v.provider !== "string" || typeof v.id !== "string") continue;
    const clash = await scope.findMany(schema.externalRefs, {
      where: and(
        eq(schema.externalRefs.provider, v.provider),
        eq(schema.externalRefs.externalId, v.id),
        recordId ? ne(schema.externalRefs.recordId, recordId) : undefined,
      ),
      limit: 1,
    });
    if (clash.length) {
      issues.push({
        field: f.key,
        message: `${f.name}: another record already has ${v.provider} id ${v.id}`,
      });
    }
  }
  return issues;
}

/**
 * Fills file values in from their uploads (callers may send only the id, and names or types
 * they send aren't trusted), and flags files that aren't in this workspace.
 */
async function resolveFiles(
  scope: WorkspaceScope,
  type: LoadedType,
  data: RecordData,
): Promise<RecordIssue[]> {
  const wanted = type.fields.flatMap((f) => {
    const id = f.kind === "file" ? (data[f.key] as { id?: unknown } | undefined)?.id : undefined;
    return isFileId(id) ? [{ field: f, id: id.toLowerCase() }] : [];
  });
  const found = await filesById(
    scope,
    wanted.map((w) => w.id),
  );
  const issues: RecordIssue[] = [];
  for (const { field, id } of wanted) {
    const file = found.get(id);
    if (file) data[field.key] = file;
    else issues.push({ field: field.key, message: `${field.name}: the file no longer exists` });
  }
  return issues;
}

async function writeLinks(scope: WorkspaceScope, recordId: string, links: Map<string, string[]>) {
  for (const [fieldKey, ids] of links) {
    await scope.db
      .delete(schema.links)
      .where(
        scope.where(
          schema.links,
          eq(schema.links.fromId, recordId),
          eq(schema.links.fieldKey, fieldKey),
        ),
      );
    if (ids.length) {
      await scope.insertMany(
        schema.links,
        ids.map((toId, position) => ({ fromId: recordId, toId, fieldKey, position })),
      );
    }
  }
}

async function writeExternalRefs(
  scope: WorkspaceScope,
  type: LoadedType | null,
  recordId: string,
  data: RecordData,
) {
  await scope.db
    .delete(schema.externalRefs)
    .where(
      scope.where(
        schema.externalRefs,
        and(eq(schema.externalRefs.recordId, recordId), eq(schema.externalRefs.origin, "field")),
      ),
    );
  for (const f of type?.fields ?? []) {
    if (f.kind !== "externalRef") continue;
    const v = data[f.key] as { provider?: unknown; id?: unknown; url?: unknown } | undefined;
    if (!v || typeof v.provider !== "string" || typeof v.id !== "string") continue;
    await scope.db
      .insert(schema.externalRefs)
      .values({
        workspaceId: scope.workspaceId,
        recordId,
        provider: v.provider,
        externalId: v.id,
        url: typeof v.url === "string" ? v.url : null,
      })
      .onConflictDoNothing();
  }
}

type Prepared = {
  data: RecordData;
  links: Map<string, string[]>;
  issues: RecordIssue[];
  title: string | null;
};

/** Normalise, split relations out, validate. Shared by create, update and revalidation. */
async function prepare(
  scope: WorkspaceScope,
  type: LoadedType | null,
  input: RecordData,
  current: { id: string; links: Map<string, RecordRef[]> } | null,
): Promise<Prepared> {
  const rel = relationFields(type);
  const data: RecordData = { ...input };
  const wanted = new Map<string, string[]>();
  for (const f of rel) {
    if (f.key in data) wanted.set(f.key, idList(data[f.key]));
    delete data[f.key];
  }
  const normalized = type ? normalizeRecordData(type.fields, data) : data;
  const fileIssues = type ? await resolveFiles(scope, type, normalized) : [];

  let links = new Map<string, string[]>();
  const issues: RecordIssue[] = [];
  if (type) {
    const checked = await checkLinks(scope, type, wanted);
    links = checked.links;
    issues.push(...checked.issues);
    // Validate relations as id arrays alongside the JSONB data (required, single vs multiple).
    const forValidation: RecordData = { ...normalized };
    for (const f of rel) {
      const ids = links.get(f.key) ?? current?.links.get(f.key)?.map((r) => r.id) ?? [];
      if (ids.length) forValidation[f.key] = ids;
    }
    const fieldIssues = validateRecordData(
      type.fields,
      forValidation,
      `${type.id}:${type.version}`,
    );
    for (const i of fieldIssues) {
      if (!issues.some((x) => x.field === i.field)) issues.push(i);
    }
    issues.push(...fileIssues);
    issues.push(...(await checkExternalRefs(scope, type, normalized, current?.id ?? null)));
  }
  return { data: normalized, links, issues, title: deriveTitle(type, normalized) };
}

export async function createRecord(
  scope: WorkspaceScope,
  input: { typeId: string | null; data: RecordData; source?: Record<string, unknown> },
): Promise<RecordItem> {
  const type = input.typeId ? await requireType(scope, input.typeId) : null;
  const p = await prepare(scope, type, input.data, null);
  if (type?.settings.strict && p.issues.length) {
    throw new ValidationError("Record is invalid", p.issues);
  }
  const id = await scope.transaction(async (tx) => {
    const row = await tx.insert(schema.records, {
      typeId: type?.id ?? null,
      data: p.data,
      title: p.title,
      valid: p.issues.length === 0,
      issues: p.issues,
      source: input.source ?? null,
    });
    await writeLinks(tx, row.id, p.links);
    await writeExternalRefs(tx, type, row.id, p.data);
    return row.id;
  });
  return getRecord(scope, id);
}

/** Merges `patch` into the record's data; keys set to null are removed. */
export async function updateRecord(
  scope: WorkspaceScope,
  id: string,
  patch: RecordData,
): Promise<RecordItem> {
  const row = await scope.findById(schema.records, id);
  if (!row || row.deletedAt) throw new NotFoundError("Record not found");
  const type = row.typeId ? await requireType(scope, row.typeId) : null;
  const currentLinks = (await linksFor(scope, [id])).get(id) ?? new Map();

  const merged: RecordData = { ...row.data };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete merged[k];
    else merged[k] = v;
  }
  // Relation keys in the patch replace that field's links (null clears them).
  for (const f of relationFields(type)) {
    if (f.key in patch) merged[f.key] = patch[f.key] ?? [];
  }
  const p = await prepare(scope, type, merged, { id, links: currentLinks });
  if (type?.settings.strict && p.issues.length) {
    throw new ValidationError("Record is invalid", p.issues);
  }
  await scope.transaction(async (tx) => {
    await tx.update(schema.records, id, {
      data: p.data,
      title: p.title,
      valid: p.issues.length === 0,
      issues: p.issues,
    });
    await writeLinks(tx, id, p.links);
    await writeExternalRefs(tx, type, id, p.data);
  });
  return getRecord(scope, id);
}

/**
 * Re-runs validation and title derivation for every record of a type (after a schema
 * change). Lenient regardless of `strict`: existing data is flagged, never rejected.
 */
export async function revalidateType(
  scope: WorkspaceScope,
  typeId: string,
): Promise<{ total: number; invalid: number }> {
  const type = await requireType(scope, typeId);
  const rows = await scope.findMany(schema.records, {
    where: and(eq(schema.records.typeId, typeId), isNull(schema.records.deletedAt)),
  });
  const links = await linksFor(
    scope,
    rows.map((r) => r.id),
  );
  let invalid = 0;
  for (const row of rows) {
    const current = links.get(row.id) ?? new Map<string, RecordRef[]>();
    const p = await prepare(scope, type, row.data, { id: row.id, links: current });
    if (p.issues.length) invalid++;
    await scope.update(schema.records, row.id, {
      data: p.data,
      title: p.title,
      valid: p.issues.length === 0,
      issues: p.issues,
    });
  }
  return { total: rows.length, invalid };
}

export async function getRecord(scope: WorkspaceScope, id: string): Promise<RecordItem> {
  const row = await scope.findById(schema.records, id);
  if (!row || row.deletedAt) throw new NotFoundError("Record not found");
  const type = row.typeId ? await requireType(scope, row.typeId) : null;
  const [links, refs] = await Promise.all([linksFor(scope, [id]), refsFor(scope, [id])]);
  return toItem(row, type, links.get(id), refs.get(id));
}

/** The manual order (ADR 0043): placed records first, then the rest, oldest first. */
export function manualOrder(dir: "asc" | "desc" = "asc"): SQL[] {
  const { position, createdAt, id } = schema.records;
  return dir === "asc"
    ? [sql`${position} asc nulls last`, asc(createdAt), asc(id)]
    : [sql`${position} desc nulls first`, desc(createdAt), desc(id)];
}

export type ListRecordsQuery = {
  typeId?: string;
  needsFixing?: boolean;
  search?: string;
  /** All must match; fields are named by key. */
  filters?: Filter[];
  sort?: string;
  dir?: "asc" | "desc";
  limit?: number;
  offset?: number;
};

export async function listRecords(
  scope: WorkspaceScope,
  q: ListRecordsQuery,
): Promise<{ items: RecordItem[]; total: number }> {
  const r = schema.records;
  let conditions: SQL[] = [];
  if (q.filters?.length) {
    const fields = q.typeId ? (await requireType(scope, q.typeId)).fields : null;
    conditions = filterConditions(scope, q.filters, fields);
  }
  const where = scope.where(
    r,
    isNull(r.deletedAt),
    ...conditions,
    q.typeId ? eq(r.typeId, q.typeId) : undefined,
    q.needsFixing ? eq(r.valid, false) : undefined,
    q.search ? ilike(r.title, containsPattern(q.search)) : undefined,
  );
  const dir = q.dir === "asc" ? asc : desc;
  let order: SQL[];
  if (q.sort === "_position") order = manualOrder(q.dir);
  else if (q.sort === "_title") order = [dir(r.title)];
  else if (q.sort === "_createdAt") order = [dir(r.createdAt)];
  else if (!q.sort || q.sort === "_updatedAt") order = [dir(r.updatedAt)];
  else if (KEY_PATTERN.test(q.sort)) {
    order = [
      sql`${r.data}->${sql.raw(quoteLiteral(q.sort))} ${sql.raw(q.dir === "asc" ? "asc" : "desc")} nulls last`,
    ];
  } else throw new ValidationError(`Can't sort by "${q.sort}"`);

  const [rows, [count]] = await Promise.all([
    scope.db
      .select()
      .from(r)
      .where(where)
      .orderBy(...order, desc(r.id))
      .limit(q.limit ?? 100)
      .offset(q.offset ?? 0),
    scope.db
      .select({ n: sql<number>`count(*)::int` })
      .from(r)
      .where(where),
  ]);

  const typeIds = [...new Set(rows.map((x) => x.typeId).filter((x): x is string => !!x))];
  const types = typeIds.length
    ? await scope.findMany(schema.typeDefs, { where: inArray(schema.typeDefs.id, typeIds) })
    : [];
  const typeById = new Map(types.map((t) => [t.id, loadedType(t)]));
  const ids = rows.map((x) => x.id);
  const [links, refs] = await Promise.all([linksFor(scope, ids), refsFor(scope, ids)]);
  return {
    items: rows.map((row) =>
      toItem(
        row,
        row.typeId ? (typeById.get(row.typeId) ?? null) : null,
        links.get(row.id),
        refs.get(row.id),
      ),
    ),
    total: count?.n ?? 0,
  };
}

/** Soft delete. Links to it disappear from other records' relations. */
export async function deleteRecord(scope: WorkspaceScope, id: string): Promise<boolean> {
  const row = await scope.findById(schema.records, id);
  if (!row || row.deletedAt) return false;
  await scope.update(schema.records, id, { deletedAt: new Date() });
  await scope.db
    .delete(schema.externalRefs)
    .where(scope.where(schema.externalRefs, eq(schema.externalRefs.recordId, id)));
  return true;
}
