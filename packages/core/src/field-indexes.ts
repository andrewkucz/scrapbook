/**
 * On-demand field indexes (ADR 0042): a field marked `indexed` gets a partial expression index
 * over its type's records. Names carry a hash of the definition, so a changed key, kind or
 * option makes a new index and drops the old one.
 */
import { createHash } from "node:crypto";

import type { Database } from "@scrapbook/db";
import {
  type FieldDef,
  KEY_PATTERN,
  comparableSql,
  isIndexable,
  quoteIdent,
  quoteLiteral,
} from "@scrapbook/fields";
import { sql } from "drizzle-orm";

const PREFIX = "sbf_";
const typePrefix = (typeId: string) => `${PREFIX}${typeId.replaceAll("-", "")}_`;

/** The indexes a type's fields ask for, by name. */
export function fieldIndexStatements(typeId: string, fields: FieldDef[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const field of fields) {
    if (!field.indexed || !isIndexable(field.kind)) continue;
    if (!KEY_PATTERN.test(field.key)) throw new Error(`Invalid field key: ${field.key}`);
    const expression = comparableSql(field, { data: "data", key: quoteLiteral(field.key) });
    const definition = `on public.records using ${field.kind === "geo" ? "gist" : "btree"} ((${expression})) where type_id = ${quoteLiteral(typeId)} and deleted_at is null`;
    const hash = createHash("sha256").update(definition).digest("hex").slice(0, 12);
    const name = `${typePrefix(typeId)}${hash}`;
    out.set(name, `create index if not exists ${quoteIdent(name)} ${definition}`);
  }
  return out;
}

async function indexNames(db: Database, prefix: string): Promise<string[]> {
  const { rows } = await db.execute<{ name: string }>(sql`
    select indexname as name from pg_indexes
    where schemaname = 'public' and tablename = 'records' and starts_with(indexname, ${prefix})`);
  return rows.map((r) => r.name);
}

const drop = (db: Database, name: string) =>
  db.execute(sql.raw(`drop index if exists public.${quoteIdent(name)}`));

/** Creates and drops indexes until they match the type's fields. No fields: drops them all. */
export async function syncFieldIndexes(db: Database, typeId: string, fields: FieldDef[]) {
  const wanted = fieldIndexStatements(typeId, fields);
  const existing = await indexNames(db, typePrefix(typeId));
  for (const name of existing) if (!wanted.has(name)) await drop(db, name);
  for (const [name, statement] of wanted) {
    if (!existing.includes(name)) await db.execute(sql.raw(statement));
  }
}

/** Drops indexes of types that are gone (deleted with their workspace by cascade). */
export async function dropOrphanFieldIndexes(db: Database): Promise<string[]> {
  const { rows } = await db.execute<{ name: string }>(sql`
    select i.indexname as name from pg_indexes i
    where i.schemaname = 'public' and i.tablename = 'records' and starts_with(i.indexname, ${PREFIX})
      and not exists (
        select 1 from type_defs t
        where starts_with(i.indexname, ${PREFIX} || replace(t.id::text, '-', '') || '_')
      )`);
  for (const { name } of rows) await drop(db, name);
  return rows.map((r) => r.name);
}
