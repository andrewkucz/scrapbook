/** Pure helpers for reviewing trait update diffs (ADR 0025). */
import type { OutdatedTrait, TraitChange } from "@scrapbook/contract";
import { FIELD_KIND_INFO, type FieldDef } from "@scrapbook/fields/defs";

export const TRAIT_CHANGE_LABELS: Record<TraitChange["change"], string> = {
  add: "Add field",
  update: "Update field",
  adopt: "Link existing field",
  remove: "Remove field",
};

export const TRAIT_PROP_LABELS: Record<TraitChange["props"][number], string> = {
  name: "Name",
  key: "Key",
  kind: "Kind",
  options: "Options",
  required: "Required",
  description: "Description",
};

/** Removes are opt-in: they delete the type's field. Everything else is pre-selected. */
export function defaultSelected(changes: TraitChange[]): string[] {
  return changes.filter((c) => c.change !== "remove").map((c) => c.id);
}

function formatValue(value: unknown): string {
  if (value === undefined || value === null || value === "") return "none";
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "none";
    return value
      .map((v) => (v && typeof v === "object" && "label" in v ? String(v.label) : formatValue(v)))
      .join(", ");
  }
  return JSON.stringify(value);
}

/** One line for a field's options, e.g. "choices: Low, High · unit: kg". */
export function summarizeOptions(options: Record<string, unknown> | undefined): string {
  const parts = Object.entries(options ?? {})
    .filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0))
    .map(([k, v]) => `${k}: ${formatValue(v)}`);
  return parts.length ? parts.join(" · ") : "none";
}

/** A field property as shown in the review: the kind's label, options summarized, etc. */
export function propText(field: FieldDef | null, prop: TraitChange["props"][number]): string {
  if (!field) return "none";
  switch (prop) {
    case "kind":
      return FIELD_KIND_INFO[field.kind].label;
    case "options":
      return summarizeOptions(field.options as Record<string, unknown>);
    case "required":
      return field.required ? "yes" : "no";
    default:
      return formatValue(field[prop]);
  }
}

/** Outdated rows grouped by trait, for "N types use an older version". */
export function outdatedByTrait(rows: OutdatedTrait[]): Map<string, OutdatedTrait[]> {
  const byTrait = new Map<string, OutdatedTrait[]>();
  for (const r of rows) byTrait.set(r.traitId, [...(byTrait.get(r.traitId) ?? []), r]);
  return byTrait;
}

export function olderVersionLabel(count: number): string {
  return count === 1 ? "1 type uses an older version" : `${count} types use an older version`;
}
