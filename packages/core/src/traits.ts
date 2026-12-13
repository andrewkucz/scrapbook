import type { Trait } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import { type FieldDef, type FieldListInput, fieldListSchema, toKey } from "@scrapbook/fields";
import { asc, eq } from "drizzle-orm";

import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { parseFieldList } from "./field-list";
import type { WorkspaceScope } from "./scope";

type TraitRow = typeof schema.traits.$inferSelect;

/** Seed data, not code-level domain: a generic lifecycle any type can copy. */
const SEED_TRAITS = [
  {
    key: "trackable",
    name: "Trackable",
    description: "Status plus when you started and finished",
    fields: [
      {
        id: "status",
        key: "status",
        name: "Status",
        kind: "status",
        options: {
          choices: [
            { key: "want", label: "Want" },
            { key: "in_progress", label: "In progress" },
            { key: "done", label: "Done" },
          ],
        },
      },
      { id: "started", key: "started", name: "Started", kind: "date" },
      { id: "finished", key: "finished", name: "Finished", kind: "date" },
    ],
  },
];

export async function seedTraits(scope: WorkspaceScope) {
  const existing = await scope.findMany(schema.traits);
  for (const seed of SEED_TRAITS) {
    if (existing.some((t) => t.key === seed.key)) continue;
    await scope.insert(schema.traits, { ...seed, fields: fieldListSchema.parse(seed.fields) });
  }
}

export function toTrait(row: TraitRow): Trait {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    version: row.version,
    fields: row.fields as FieldDef[],
    updatedAt: row.updatedAt.toISOString(),
  };
}

function checkTraitFields(input: FieldListInput): FieldDef[] {
  const fields = parseFieldList(input);
  if (fields.some((f) => f.kind === "relation")) {
    throw new ValidationError("Traits can't contain relation fields (their target is per type)");
  }
  return fields;
}

export async function listTraits(scope: WorkspaceScope): Promise<Trait[]> {
  const rows = await scope.findMany(schema.traits, { orderBy: asc(schema.traits.name) });
  return rows.map(toTrait);
}

export async function createTrait(
  scope: WorkspaceScope,
  input: { key?: string; name: string; description?: string | null; fields: FieldListInput },
): Promise<Trait> {
  const fields = checkTraitFields(input.fields);
  const key = input.key ?? toKey(input.name, "trait");
  const clash = await scope.findMany(schema.traits, { where: eq(schema.traits.key, key) });
  if (clash.length) throw new ConflictError(`A trait with key "${key}" already exists`);
  const row = await scope.insert(schema.traits, {
    key,
    name: input.name,
    description: input.description ?? null,
    fields,
  });
  return toTrait(row);
}

/** Bumps the version; types that copied an earlier version keep their copy. */
export async function updateTrait(
  scope: WorkspaceScope,
  id: string,
  input: { name: string; description?: string | null; fields: FieldListInput },
): Promise<Trait> {
  const fields = checkTraitFields(input.fields);
  const current = await scope.findById(schema.traits, id);
  if (!current) throw new NotFoundError("Trait not found");
  const row = await scope.update(schema.traits, id, {
    name: input.name,
    description: input.description ?? null,
    fields,
    version: current.version + 1,
  });
  return toTrait(row!);
}

export async function deleteTrait(scope: WorkspaceScope, id: string): Promise<boolean> {
  return scope.delete(schema.traits, id);
}
