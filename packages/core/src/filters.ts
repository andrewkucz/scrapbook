/**
 * Record filters as SQL (ADR 0041). Conditions never fail on badly typed values: a value the
 * kind can't read counts as no match (and isn't empty).
 */
import { schema } from "@scrapbook/db";
import {
  type FieldDef,
  type Filter,
  type FilterTest,
  KEY_PATTERN,
  comparableSql,
  filterField,
  quoteLiteral,
  resolveFilter,
} from "@scrapbook/fields";
import { type SQL, and, exists, ilike, inArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { ValidationError } from "./errors";
import type { WorkspaceScope } from "./scope";

const r = schema.records;

/** `%text%` with LIKE's own characters taken literally. */
export const containsPattern = (text: string) => `%${text.replace(/[%_\\]/g, "\\$&")}%`;

/** Conditions for `filters` (all must match). `fields` are the type's; none without a type. */
export function filterConditions(
  scope: WorkspaceScope,
  filters: Filter[],
  fields: FieldDef[] | null,
  now = new Date(),
): SQL[] {
  return filters.map((filter) => {
    const field = filterField(fields ?? [], filter.field, "key");
    if (!field) {
      const why = fields ? "this type has no such field" : "filters on fields need a type";
      throw new ValidationError(`Can't filter by "${filter.field}": ${why}`);
    }
    const resolved = resolveFilter(filter, field, now);
    if (!resolved.ok) throw new ValidationError(resolved.error);
    const condition = testSql(scope, field, resolved.test);
    return resolved.test.not ? sql`(${condition}) is not true` : condition;
  });
}

const OPERATORS = { eq: "=", lt: "<", lte: "<=", gt: ">", gte: ">=" } as const;

function testSql(scope: WorkspaceScope, field: FieldDef, test: FilterTest): SQL {
  const system = field.key.startsWith("_");
  if (!system && !KEY_PATTERN.test(field.key)) throw new ValidationError("Invalid field key");
  const key = sql.raw(quoteLiteral(field.key));

  if (field.kind === "relation") return linkedSql(scope, field.key, test);

  switch (test.type) {
    case "empty":
      if (field.key === "_title") return sql`coalesce(${r.title}, '') = ''`;
      if (system) return sql`false`;
      return sql`coalesce(${r.data}->${key}, 'null') in ('null', '""', '[]')`;
    case "contains":
      return ilike(textSql(field, key), containsPattern(test.text));
    case "in":
      // Containment can use the GIN index on `data`.
      if (field.kind === "multiSelect") return or(...test.values.map((v) => has(field.key, [v])))!;
      return inArray(valueSql(field), test.values);
    case "all":
      return has(field.key, test.values);
    case "between": {
      const value = valueSql(field);
      return sql`(${value} >= ${test.from}::timestamptz and ${value} < ${test.to}::timestamptz)`;
    }
    case "compare": {
      const operator = sql.raw(OPERATORS[test.op]);
      const given = String(test.value);
      if (field.kind === "date") return sql`${valueSql(field)} ${operator} ${given}::date`;
      if (field.kind === "datetime") {
        return sql`${valueSql(field)} ${operator} ${given}::timestamptz`;
      }
      if (typeof test.value === "number" && comparableSql(field, { data: "", key: "" })) {
        return sql`${valueSql(field)} ${operator} ${given}::numeric`;
      }
      return sql`lower(${textSql(field, key)}) = lower(${given})`;
    }
    case "near":
      return nearSql(valueSql(field), test);
  }
}

const has = (key: string, values: string[]) =>
  sql`${r.data} @> ${JSON.stringify({ [key]: values })}::jsonb`;

/** The text `contains` and text equality look at. */
function textSql(field: FieldDef, key: SQL): SQL {
  if (field.key === "_title") return sql`${r.title}`;
  if (field.kind === "file") return sql`${r.data}->${key}->>'name'`;
  if (field.kind === "externalRef") return sql`${r.data}->${key}->>'id'`;
  return sql`${r.data}->>${key}`;
}

function valueSql(field: FieldDef): SQL {
  if (field.key === "_createdAt") return sql`${r.createdAt}`;
  if (field.key === "_updatedAt") return sql`${r.updatedAt}`;
  const expression = comparableSql(field, {
    data: '"records"."data"',
    key: quoteLiteral(field.key),
  });
  if (!expression) throw new ValidationError(`Can't compare "${field.name}"`);
  return sql.raw(`(${expression})`);
}

/** Relations are links to records that still exist. */
function linkedSql(scope: WorkspaceScope, key: string, test: FilterTest): SQL {
  const l = schema.links;
  const target = alias(r, "linked");
  const linked = (ids?: string[]) =>
    exists(
      scope.db
        .select({ one: sql`1` })
        .from(l)
        .innerJoin(target, sql`${target.id} = ${l.toId} and ${target.deletedAt} is null`)
        .where(
          scope.where(
            l,
            sql`${l.fromId} = ${r.id}`,
            sql`${l.fieldKey} = ${key}`,
            ids ? inArray(l.toId, ids) : undefined,
          ),
        ),
    );
  if (test.type === "in") return linked(test.values);
  if (test.type === "all") return and(...test.values.map((id) => linked([id])))!;
  return sql`not ${linked()}`;
}

const EARTH_KM = 6371;

/** Great-circle distance, after a box around the circle that a GiST index can answer. */
function nearSql(point: SQL, { lat, lng, km }: { lat: number; lng: number; km: number }): SQL {
  const dLat = (km / EARTH_KM) * (180 / Math.PI) * 1.001;
  const [south, north] = [lat - dLat, lat + dLat];
  // The circle's widest longitude; every longitude when it reaches a pole.
  const ratio = Math.sin(km / EARTH_KM) / Math.cos((lat * Math.PI) / 180);
  const dLng =
    south <= -90 || north >= 90 || ratio >= 1 ? 360 : Math.asin(ratio) * (180 / Math.PI) * 1.001;
  const box = (offset: number) =>
    sql`${point} <@ box(point(${lng - dLng + offset}::float8, ${south}::float8), point(${lng + dLng + offset}::float8, ${north}::float8))`;
  // A second box for circles that cross the 180° line.
  const boxes = [box(0)];
  if (dLng < 360 && lng - dLng < -180) boxes.push(box(360));
  if (dLng < 360 && lng + dLng > 180) boxes.push(box(-360));
  const half = (degrees: SQL) => sql`power(sin(radians(${degrees}) / 2), 2)`;
  const h = sql`${half(sql`${point}[1] - ${lat}::float8`)} + cos(radians(${lat}::float8)) * cos(radians(${point}[1])) * ${half(sql`${point}[0] - ${lng}::float8`)}`;
  return sql`((${or(...boxes)}) and ${2 * EARTH_KM}::float8 * asin(sqrt(least(1, greatest(0, ${h})))) <= ${km}::float8)`;
}
