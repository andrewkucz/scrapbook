/**
 * Automation triggers: "a record of type T reaches state S → send it to destination D".
 * The small generic mechanism for outbound flows (docs/use-cases.md), not a workflow builder.
 */
import { oc } from "@orpc/contract";
import { z } from "zod";

export const triggerSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  typeId: z.uuid(),
  typeName: z.string().nullable(),
  /**
   * JSONata over `{record, previous, workspace}`. `record` is the record as destinations see
   * it (`record.data.<key>`); `previous` is its data before the change (null on create).
   * The trigger fires when the condition becomes true: on create, or when an update turns
   * it from false to true. Edits that keep it true don't fire again.
   */
  condition: z.string(),
  destinationId: z.uuid(),
  destinationName: z.string().nullable(),
  enabled: z.boolean(),
  /** Sends started in the last 30 days. */
  fires: z.number().int(),
  lastFiredAt: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime(),
});
export type Trigger = z.infer<typeof triggerSchema>;

const triggerInput = z.object({
  name: z.string().min(1).max(200),
  typeId: z.uuid(),
  condition: z.string().min(1).max(5_000),
  destinationId: z.uuid(),
  enabled: z.boolean().optional(),
});

const triggers = {
  list: oc
    .route({ method: "GET", path: "/triggers", tags: ["triggers"], summary: "List triggers" })
    .input(z.object({ typeId: z.uuid().optional() }))
    .output(z.array(triggerSchema)),
  create: oc
    .route({ method: "POST", path: "/triggers", tags: ["triggers"], summary: "Add a trigger" })
    .input(triggerInput)
    .output(triggerSchema),
  update: oc
    .route({ method: "PUT", path: "/triggers/{id}", tags: ["triggers"], summary: "Edit a trigger" })
    .input(triggerInput.extend({ id: z.uuid() }))
    .output(triggerSchema),
  delete: oc
    .route({
      method: "DELETE",
      path: "/triggers/{id}",
      tags: ["triggers"],
      summary: "Delete a trigger",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  /** Evaluates a condition against a record as it is now (as if it had just been created). */
  test: oc
    .route({
      method: "POST",
      path: "/triggers/test",
      tags: ["triggers"],
      summary: "Test a trigger condition",
    })
    .input(z.object({ condition: z.string().max(5_000), recordId: z.uuid() }))
    .output(
      z.object({
        context: z.record(z.string(), z.unknown()),
        matched: z.boolean().nullable(),
        error: z.string().nullable(),
      }),
    ),
};

export const automationContract = { triggers };
