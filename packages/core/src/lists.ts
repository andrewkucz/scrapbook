/**
 * Lists (ADR 0043): records written as one line of text each, in a manual order. The text goes
 * into the type's display field. Works for any type; one with `settings.list` opens this way.
 */
import type { RecordItem } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import { type FieldDef, itemFieldOf, kindOf } from "@scrapbook/fields";
import { and, eq, isNull, sql } from "drizzle-orm";

import { NotFoundError, ValidationError } from "./errors";
import {
  type LoadedType,
  createRecord,
  getRecord,
  loadedType,
  manualOrder,
  updateRecord,
} from "./records";
import type { WorkspaceScope } from "./scope";

async function requireListType(scope: WorkspaceScope, typeId: string): Promise<LoadedType> {
  const row = await scope.findById(schema.typeDefs, typeId);
  if (!row) throw new NotFoundError("Type not found");
  return loadedType(row);
}

function requireItemField(type: LoadedType): FieldDef {
  const field = itemFieldOf(type.fields, type.settings);
  if (!field) throw new ValidationError("This type has no display field that text can go into");
  return field;
}

/** Text as the field's value. What doesn't convert is kept as typed, for validation to flag. */
function valueFromText(text: string, field: FieldDef): unknown {
  const parsed = kindOf(field).fromText(text, field);
  return parsed.ok ? parsed.value : text;
}

/**
 * Puts records (already in the type) right after `after`, or first when it's null, and
 * numbers the type's records 1…n. The order isn't an edit: `updated_at` stays as it was.
 */
async function placeRecords(
  scope: WorkspaceScope,
  typeId: string,
  ids: string[],
  after: string | null,
) {
  // One reorder of a type at a time, or two could number from the same starting order. Not
  // `for update`: that waits for others' new records, which wait for this one's.
  await scope.db
    .select({ id: schema.typeDefs.id })
    .from(schema.typeDefs)
    .where(scope.where(schema.typeDefs, eq(schema.typeDefs.id, typeId)))
    .for("no key update");
  const r = schema.records;
  const rows = await scope.db
    .select({ id: r.id, position: r.position })
    .from(r)
    .where(scope.where(r, eq(r.typeId, typeId), isNull(r.deletedAt)))
    .orderBy(...manualOrder());
  const moving = new Set(ids);
  const order = rows.map((x) => x.id).filter((id) => !moving.has(id));
  const at = after === null ? 0 : order.indexOf(after) + 1;
  if (after !== null && at === 0) {
    throw new ValidationError("`after` isn't another record of this type");
  }
  order.splice(at, 0, ...ids);

  const current = new Map(rows.map((x) => [x.id, x.position]));
  const changed = order.flatMap((id, i) =>
    current.get(id) === i + 1 ? [] : [{ id, position: i + 1 }],
  );
  if (!changed.length) return;
  await scope.db.execute(sql`
    update records set position = v.position
    from jsonb_to_recordset(${JSON.stringify(changed)}::jsonb) as v(id uuid, position int)
    where records.id = v.id and records.workspace_id = ${scope.workspaceId}`);
}

/**
 * Adds one record per text, in order: after the record `after`, first when it's null, last
 * when it's left out. Blank texts are skipped. All or nothing.
 */
export async function addItems(
  scope: WorkspaceScope,
  input: { typeId: string; texts: string[]; after?: string | null },
  source: Record<string, unknown> = { kind: "api" },
): Promise<RecordItem[]> {
  const field = requireItemField(await requireListType(scope, input.typeId));
  const texts = input.texts.filter((t) => t.trim());
  return scope.transaction(async (tx) => {
    const items: RecordItem[] = [];
    for (const text of texts) {
      const data = { [field.key]: valueFromText(text, field) };
      items.push(await createRecord(tx, { typeId: input.typeId, data, source }));
    }
    // Unplaced records already come last, oldest first.
    if (items.length && input.after !== undefined) {
      await placeRecords(
        tx,
        input.typeId,
        items.map((r) => r.id),
        input.after,
      );
    }
    return items;
  });
}

/** The type of a live record. */
async function typeOfRecord(scope: WorkspaceScope, id: string): Promise<LoadedType> {
  const [row] = await scope.findMany(schema.records, {
    where: and(eq(schema.records.id, id), isNull(schema.records.deletedAt)),
    limit: 1,
  });
  if (!row) throw new NotFoundError("Record not found");
  if (!row.typeId) throw new ValidationError("An untyped record isn't in a list");
  return requireListType(scope, row.typeId);
}

/** Sets a record's display field from text; blank text clears it. */
export async function setItemText(
  scope: WorkspaceScope,
  id: string,
  text: string,
): Promise<RecordItem> {
  const field = requireItemField(await typeOfRecord(scope, id));
  return updateRecord(scope, id, { [field.key]: text.trim() ? valueFromText(text, field) : null });
}

/** Moves a record right after another of its type, or first when `after` is null. */
export async function moveItem(
  scope: WorkspaceScope,
  id: string,
  after: string | null,
): Promise<RecordItem> {
  const type = await typeOfRecord(scope, id);
  await scope.transaction((tx) => placeRecords(tx, type.id, [id], after));
  return getRecord(scope, id);
}
