/**
 * Field-kind registry (ADR 0004): a closed set of coded building blocks. Each kind is one
 * module with a JSON Schema fragment, converters, filter operators and an index strategy;
 * web and native widgets live in the apps and bind to kinds by name.
 * The first set of kinds arrives in Phase 1.
 */
export type JSONSchema = Record<string, unknown>;

/** A field as stored in `type_defs.fields`. */
export interface FieldDef<O = Record<string, unknown>> {
  key: string;
  name: string;
  kind: string;
  options?: O;
  required?: boolean;
  hidden?: boolean;
  /** Provenance when copied from a trait (copy-on-create). */
  trait?: { id: string; version: number };
}

export interface FieldKind<V = unknown, O = Record<string, unknown>> {
  kind: string;
  label: string;
  /** JSON Schema fragment for one value of this kind. */
  schema(field: FieldDef<O>): JSONSchema;
  /** Optional normalisation before validation (e.g. trim, coerce). Returns the value as-is when it cannot normalise it. */
  normalize?(value: unknown, field: FieldDef<O>): V;
}

export const fieldKinds = new Map<string, FieldKind<any, any>>();

export function registerFieldKind(kind: FieldKind<any, any>) {
  if (fieldKinds.has(kind.kind)) throw new Error(`Field kind already registered: ${kind.kind}`);
  fieldKinds.set(kind.kind, kind);
}
