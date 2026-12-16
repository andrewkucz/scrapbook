/**
 * Type library (ADR 0030): ready-made types, kept as data in `seeds/type-templates.json`.
 * Adding one copies its fields and views into the workspace as an ordinary type; nothing
 * links back to the library afterwards.
 */
import type { TypeDef, TypeTemplate } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import { viewConfigSchema, viewKindSchema } from "@scrapbook/fields/views";
import { keySchema } from "@scrapbook/fields";
import { z } from "zod";

import { NotFoundError } from "./errors";
import { parseFieldList } from "./field-list";
import type { WorkspaceScope } from "./scope";
import raw from "./seeds/type-templates.json" with { type: "json" };
import { createType } from "./types";
import { createView } from "./views";
import type { Workspace } from "./workspaces";

const seedSchema = z.array(
  z.object({
    key: keySchema,
    name: z.string(),
    icon: z.string(),
    description: z.string(),
    titleField: keySchema,
    fields: z.array(z.looseObject({ key: keySchema })),
    /** Configs name fields by key: a template field's id is its key. */
    views: z.array(z.object({ name: z.string(), kind: viewKindSchema, config: viewConfigSchema })),
  }),
);

export const TYPE_TEMPLATES: TypeTemplate[] = seedSchema.parse(raw).map((t) => ({
  ...t,
  fields: parseFieldList(t.fields.map((f) => ({ ...f, id: f.key }))),
}));

/** Copies a template into the workspace; a second copy becomes "Name 2" with key `key_2`. */
export async function addTypeFromTemplate(
  scope: WorkspaceScope,
  workspace: Workspace,
  templateKey: string,
): Promise<TypeDef> {
  const template = TYPE_TEMPLATES.find((t) => t.key === templateKey);
  if (!template) throw new NotFoundError("Template not found");

  return scope.transaction(async (tx) => {
    const taken = new Set((await tx.findMany(schema.typeDefs)).map((t) => t.key));
    let copy = 1;
    const keyOf = (n: number) => (n === 1 ? template.key : `${template.key}_${n}`);
    while (taken.has(keyOf(copy))) copy++;

    const type = await createType(tx, workspace, {
      key: keyOf(copy),
      name: copy === 1 ? template.name : `${template.name} ${copy}`,
      icon: template.icon,
      settings: { titleField: template.titleField, description: template.description },
      fields: template.fields,
    });
    for (const view of template.views) await createView(tx, { ...view, typeId: type.id });
    return type;
  });
}
