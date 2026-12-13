/**
 * Saved views (ADR 0021): a type's records as a table, list, gallery, board, calendar, map or
 * ranked list. Every type also has an implicit table; saved views are extra, ordered tabs.
 */
import { oc } from "@orpc/contract";
import { viewConfigSchema, viewKindSchema } from "@scrapbook/fields/views";
import { z } from "zod";

export const viewSchema = z.object({
  id: z.uuid(),
  typeId: z.uuid(),
  kind: viewKindSchema,
  name: z.string(),
  config: viewConfigSchema,
  position: z.number().int(),
  /** Problems against the type's current fields (e.g. a bound field was deleted). */
  issues: z.array(z.string()),
  updatedAt: z.iso.datetime(),
});
export type View = z.infer<typeof viewSchema>;

const viewInput = z.object({
  name: z.string().min(1).max(100),
  kind: viewKindSchema,
  config: viewConfigSchema.default({}),
});

const views = {
  list: oc
    .route({ method: "GET", path: "/views", tags: ["views"], summary: "List a type's views" })
    .input(z.object({ typeId: z.uuid() }))
    .output(z.array(viewSchema)),
  get: oc
    .route({ method: "GET", path: "/views/{id}", tags: ["views"], summary: "Get a view" })
    .input(z.object({ id: z.uuid() }))
    .output(viewSchema),
  /** Rejects configs whose bindings don't fit the type's fields. */
  create: oc
    .route({ method: "POST", path: "/views", tags: ["views"], summary: "Add a view" })
    .input(viewInput.extend({ typeId: z.uuid() }))
    .output(viewSchema),
  update: oc
    .route({ method: "PUT", path: "/views/{id}", tags: ["views"], summary: "Edit a view" })
    .input(viewInput.extend({ id: z.uuid() }))
    .output(viewSchema),
  delete: oc
    .route({ method: "DELETE", path: "/views/{id}", tags: ["views"], summary: "Delete a view" })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  /** Sets the tab order: `ids` are the type's views in their new order. */
  reorder: oc
    .route({
      method: "POST",
      path: "/views/reorder",
      tags: ["views"],
      summary: "Reorder a type's views",
    })
    .input(z.object({ typeId: z.uuid(), ids: z.array(z.uuid()).max(100) }))
    .output(z.array(viewSchema)),
};

export const viewsContract = { views };
