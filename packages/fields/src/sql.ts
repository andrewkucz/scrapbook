/** SQL for per-type views (ADR 0004): one plain view per type so external tools see tables. */
import { type FieldDef, KEY_PATTERN } from "./defs";
import { kindOf } from "./kinds";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;
export const quoteLiteral = (value: string) => `'${value.replace(/'/g, "''")}'`;

export function workspaceSchemaName(workspaceKey: string) {
  return `ws_${workspaceKey}`;
}

/** System columns are prefixed with `_` so they never clash with field keys. */
export const VIEW_SYSTEM_COLUMNS = ["_id", "_title", "_valid", "_created_at", "_updated_at"];

/** `CREATE VIEW` body for a type. Keys are validated identifiers; values are quoted anyway. */
export function typeViewSelect(typeId: string, fields: FieldDef[]): string {
  if (!UUID.test(typeId)) throw new Error(`Invalid type id: ${typeId}`);
  const cols = [
    "r.id as _id",
    "r.title as _title",
    "r.valid as _valid",
    "r.created_at as _created_at",
    "r.updated_at as _updated_at",
  ];
  for (const f of fields) {
    if (!KEY_PATTERN.test(f.key)) throw new Error(`Invalid field key: ${f.key}`);
    const expr = kindOf(f).sql({ data: "r.data", key: quoteLiteral(f.key), id: "r.id" }, f);
    cols.push(`${expr} as ${quoteIdent(f.key)}`);
  }
  return `select ${cols.join(",\n  ")}\nfrom public.records r\nwhere r.type_id = ${quoteLiteral(typeId)} and r.deleted_at is null`;
}

/** Statements that (re)create the view; run them in one transaction. */
export function typeViewStatements(
  workspaceKey: string,
  typeKey: string,
  typeId: string,
  fields: FieldDef[],
): string[] {
  if (!KEY_PATTERN.test(workspaceKey) || !KEY_PATTERN.test(typeKey)) {
    throw new Error("Invalid workspace or type key");
  }
  const schema = quoteIdent(workspaceSchemaName(workspaceKey));
  const view = `${schema}.${quoteIdent(typeKey)}`;
  return [
    `create schema if not exists ${schema}`,
    `drop view if exists ${view}`,
    `create view ${view} as\n${typeViewSelect(typeId, fields)}`,
  ];
}

export function dropTypeViewStatement(workspaceKey: string, typeKey: string): string {
  return `drop view if exists ${quoteIdent(workspaceSchemaName(workspaceKey))}.${quoteIdent(typeKey)}`;
}
