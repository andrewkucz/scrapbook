/**
 * Trait update diffs (ADR 0025). Types copy trait fields on create (ADR 0016) and never
 * change on their own. When a trait gets a new version, each type can review what differs
 * and apply some or all of it; applying is an ordinary type update, so renames and kind
 * changes migrate records the same way a hand edit does.
 *
 * Fields are matched by the trait's own field id (`trait.fieldId`), falling back to the key
 * for copies made before that was recorded.
 */
import {
  type OutdatedTrait,
  TRAIT_CHANGE_PROPS,
  type TraitChange,
  type TraitDiff,
} from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import { type FieldDef, newFieldId } from "@scrapbook/fields";

import { ConflictError, NotFoundError, ValidationError } from "./errors";
import type { JobRuntime } from "./jobs";
import type { WorkspaceScope } from "./scope";
import { updateType } from "./types";
import type { Workspace } from "./workspaces";

type Prop = (typeof TRAIT_CHANGE_PROPS)[number];

function stable(value: unknown): string {
  return JSON.stringify(value ?? null, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

function differs(a: FieldDef, b: FieldDef): Prop[] {
  return TRAIT_CHANGE_PROPS.filter((p) => {
    if (p === "required") return !!a.required !== !!b.required;
    if (p === "description") return (a.description ?? "") !== (b.description ?? "");
    if (p === "options") return a.kind === b.kind && stable(a.options) !== stable(b.options);
    return a[p] !== b[p];
  });
}

/** The type's field rebuilt from the trait's: keeps the type's id, `hidden` and `indexed`. */
function fromTrait(tf: FieldDef, local: FieldDef | null, trait: { id: string; version: number }) {
  return {
    ...tf,
    id: local?.id ?? newFieldId(),
    hidden: local?.hidden,
    indexed: local ? local.indexed : tf.indexed,
    trait: { id: trait.id, version: trait.version, fieldId: tf.id },
  } as FieldDef;
}

async function load(scope: WorkspaceScope, traitId: string, typeId: string) {
  const [trait, type] = await Promise.all([
    scope.findById(schema.traits, traitId),
    scope.findById(schema.typeDefs, typeId),
  ]);
  if (!trait) throw new NotFoundError("Trait not found");
  if (!type) throw new NotFoundError("Type not found");
  return {
    trait,
    type,
    traitFields: trait.fields as FieldDef[],
    fields: type.fields as FieldDef[],
  };
}

export function computeTraitDiff(
  trait: { id: string; version: number },
  traitFields: FieldDef[],
  fields: FieldDef[],
): TraitChange[] {
  const tagged = fields.filter((f) => f.trait?.id === trait.id);
  const matched = new Set<string>();
  const changes: TraitChange[] = [];
  const keyTaken = (key: string, except: string | undefined) =>
    fields.some((f) => f.key === key && f.id !== except);

  for (const tf of traitFields) {
    const local =
      tagged.find((f) => f.trait?.fieldId === tf.id) ??
      tagged.find((f) => !f.trait?.fieldId && f.key === tf.key && !matched.has(f.id));
    if (local) {
      matched.add(local.id);
      const props = differs(local, tf);
      if (!props.length) continue;
      const after = fromTrait(tf, local, trait);
      changes.push({
        id: `update:${tf.id}`,
        change: "update",
        fieldKey: local.key,
        props,
        before: local,
        after,
        warning:
          props.includes("key") && keyTaken(tf.key, local.id)
            ? `The type already has another field with key "${tf.key}"`
            : props.includes("kind")
              ? "Existing values are converted; ones that can't be are flagged as needing fixing"
              : null,
      });
      continue;
    }
    const same = fields.find((f) => f.key === tf.key && f.trait?.id !== trait.id);
    if (same) {
      changes.push({
        id: `adopt:${tf.id}`,
        change: "adopt",
        fieldKey: same.key,
        props: differs(same, tf),
        before: same,
        after: fromTrait(tf, same, trait),
        warning: same.trait
          ? "This field comes from another trait; adopting moves it to this one"
          : same.kind !== tf.kind
            ? "Existing values are converted; ones that can't be are flagged as needing fixing"
            : null,
      });
      continue;
    }
    changes.push({
      id: `add:${tf.id}`,
      change: "add",
      fieldKey: tf.key,
      props: [],
      before: null,
      after: fromTrait(tf, null, trait),
      warning: null,
    });
  }
  for (const f of tagged) {
    if (matched.has(f.id)) continue;
    changes.push({
      id: `remove:${f.id}`,
      change: "remove",
      fieldKey: f.key,
      props: [],
      before: f,
      after: null,
      warning: "Removes the field from this type",
    });
  }
  return changes;
}

export async function traitDiff(
  scope: WorkspaceScope,
  input: { traitId: string; typeId: string },
): Promise<TraitDiff> {
  const { trait, type, traitFields, fields } = await load(scope, input.traitId, input.typeId);
  const versions = fields.filter((f) => f.trait?.id === trait.id).map((f) => f.trait!.version);
  return {
    trait: { id: trait.id, name: trait.name, version: trait.version },
    type: { id: type.id, name: type.name },
    copiedVersion: versions.length ? Math.min(...versions) : null,
    changes: computeTraitDiff(trait, traitFields, fields),
  };
}

/**
 * Applies the chosen changes. Fields still tagged with the trait afterwards are stamped
 * with its current version, so declined changes stop showing as updates.
 */
export async function applyTraitDiff(
  scope: WorkspaceScope,
  workspace: Workspace,
  input: { traitId: string; typeId: string; version: number; changeIds: string[] },
  jobs?: JobRuntime,
) {
  const { trait, type, traitFields, fields } = await load(scope, input.traitId, input.typeId);
  if (trait.version !== input.version) {
    throw new ConflictError("The trait changed since this diff was made; review it again");
  }
  const changes = computeTraitDiff(trait, traitFields, fields);
  const byId = new Map(changes.map((c) => [c.id, c]));
  const unknown = input.changeIds.filter((id) => !byId.has(id));
  if (unknown.length) {
    throw new ValidationError("Some changes no longer apply; review the diff again", [
      { field: "changeIds", message: unknown.join(", ") },
    ]);
  }
  const chosen = input.changeIds.map((id) => byId.get(id)!);
  const replace = new Map<string, FieldDef>();
  const remove = new Set<string>();
  const add: FieldDef[] = [];
  for (const c of chosen) {
    if (c.change === "add") add.push(c.after as FieldDef);
    else if (c.change === "remove") remove.add(c.before!.id);
    else replace.set(c.before!.id, c.after as FieldDef);
  }
  const next = [
    ...fields.filter((f) => !remove.has(f.id)).map((f) => replace.get(f.id) ?? f),
    ...add,
  ].map((f) =>
    f.trait?.id === trait.id
      ? ({ ...f, trait: { ...f.trait, version: trait.version } } as FieldDef)
      : f,
  );
  return updateType(
    scope,
    workspace,
    { id: type.id, name: type.name, icon: type.icon, fields: next },
    jobs,
  );
}

/** Every (type, trait) pair where the type copied an older version than the trait's. */
export async function outdatedTraits(scope: WorkspaceScope): Promise<OutdatedTrait[]> {
  const [traits, types] = await Promise.all([
    scope.findMany(schema.traits),
    scope.findMany(schema.typeDefs),
  ]);
  const traitById = new Map(traits.map((t) => [t.id, t]));
  const out: OutdatedTrait[] = [];
  for (const type of types) {
    const oldest = new Map<string, number>();
    for (const f of type.fields as FieldDef[]) {
      if (!f.trait) continue;
      oldest.set(f.trait.id, Math.min(oldest.get(f.trait.id) ?? Infinity, f.trait.version));
    }
    for (const [traitId, copiedVersion] of oldest) {
      const trait = traitById.get(traitId);
      if (!trait || trait.version <= copiedVersion) continue;
      out.push({
        typeId: type.id,
        typeName: type.name,
        traitId,
        traitName: trait.name,
        copiedVersion,
        version: trait.version,
      });
    }
  }
  return out.sort((a, b) => a.typeName.localeCompare(b.typeName));
}
