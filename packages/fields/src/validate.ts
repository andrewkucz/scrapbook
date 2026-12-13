/**
 * Lenient record validation (ADR 0004): the JSON Schema is generated from the field list,
 * and failures become `issues` on the record instead of rejected writes.
 */
import { Ajv2020, type ErrorObject } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";

import { type FieldDef, type RecordData, isEmptyValue } from "./defs";
import { kindOf } from "./kinds";

// ajv-formats ships CJS; depending on the bundler the callable is the module or `.default`.
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ??
  addFormatsModule) as (ajv: Ajv2020) => Ajv2020;

export type RecordIssue = { field: string | null; message: string };

const ajv = addFormats(new Ajv2020({ allErrors: true, strict: false }));

/** JSON Schema 2020-12 for a record of a type. Unknown keys are allowed (and preserved). */
export function recordJsonSchema(fields: FieldDef[], title?: string) {
  const properties: Record<string, unknown> = {};
  for (const f of fields) {
    properties[f.key] = {
      title: f.name,
      ...(f.description ? { description: f.description } : {}),
      ...kindOf(f).schema(f),
    };
  }
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    ...(title ? { title } : {}),
    type: "object",
    properties,
    additionalProperties: true,
  };
}

/** Normalises values in place of a copy: trims, coerces numeric strings, drops empties. */
export function normalizeRecordData(fields: FieldDef[], data: RecordData): RecordData {
  const out: RecordData = { ...data };
  for (const f of fields) {
    if (!(f.key in out)) continue;
    const value = kindOf(f).normalize(out[f.key], f);
    if (isEmptyValue(value)) delete out[f.key];
    else out[f.key] = value;
  }
  return out;
}

function issueFromError(e: ErrorObject, byKey: Map<string, FieldDef>): RecordIssue {
  const key = e.instancePath.split("/")[1] ?? null;
  const field = key ? byKey.get(key) : undefined;
  let message = e.message ?? "is invalid";
  if (e.keyword === "enum") message = "is not one of the choices";
  if (e.keyword === "format") message = `is not a valid ${String(e.params.format)}`;
  if (e.keyword === "maxItems" && field?.kind === "relation") message = "allows only one link";
  return { field: key, message: `${field?.name ?? key ?? "Record"} ${message}` };
}

const cache = new Map<string, ReturnType<typeof ajv.compile>>();

/**
 * Validates normalised data. `cacheKey` (e.g. `${typeId}:${version}`) reuses the compiled
 * schema across calls.
 */
export function validateRecordData(
  fields: FieldDef[],
  data: RecordData,
  cacheKey?: string,
): RecordIssue[] {
  let validate = cacheKey ? cache.get(cacheKey) : undefined;
  if (!validate) {
    validate = ajv.compile(recordJsonSchema(fields));
    if (cacheKey) cache.set(cacheKey, validate);
  }
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const issues: RecordIssue[] = [];
  for (const f of fields) {
    if (f.required && isEmptyValue(data[f.key])) {
      issues.push({ field: f.key, message: `${f.name} is required` });
    }
  }
  if (!validate(data)) {
    // One issue per field keeps forms readable; the first error is usually the most useful.
    const seen = new Set(issues.map((i) => i.field));
    for (const e of validate.errors ?? []) {
      const issue = issueFromError(e, byKey);
      if (!seen.has(issue.field)) issues.push(issue);
      seen.add(issue.field);
    }
  }
  return issues;
}
