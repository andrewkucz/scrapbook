/**
 * Automation triggers (docs/use-cases.md, "Implication"): when a record of a type comes to
 * match a condition, send it to a destination. Edge-triggered: creating a matching record
 * fires; an update fires only when it turns the condition from false to true. That's what
 * "reaches state S" means, and it keeps ordinary edits from re-sending.
 *
 * Triggers run inline after a record write (cheap JSONata), and the send itself is a queued
 * job. A broken trigger never fails the write.
 */
import { MappingError, compileMapping, evaluateMapping } from "@scrapbook/connectors";
import type { RecordItem, Trigger } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import { and, count, desc, eq, gte, inArray, isNotNull, max } from "drizzle-orm";

import {
  type DestinationDeps,
  type MappingContext,
  mappingContext,
  sendToDestination,
} from "./destinations";
import { NotFoundError, ValidationError } from "./errors";
import type { WorkspaceScope } from "./scope";

type TriggerRow = typeof schema.triggers.$inferSelect;

const FIRES_WINDOW_DAYS = 30;

async function toTriggers(scope: WorkspaceScope, rows: TriggerRow[]): Promise<Trigger[]> {
  const ids = rows.map((r) => r.id);
  const typeIds = [...new Set(rows.map((r) => r.typeId))];
  const destIds = [...new Set(rows.map((r) => r.destinationId))];
  const runs = schema.actionRuns;
  const since = new Date(Date.now() - FIRES_WINDOW_DAYS * 86_400_000);
  const [types, dests, fires, last] = await Promise.all([
    typeIds.length
      ? scope.findMany(schema.typeDefs, { where: inArray(schema.typeDefs.id, typeIds) })
      : [],
    destIds.length
      ? scope.findMany(schema.destinations, { where: inArray(schema.destinations.id, destIds) })
      : [],
    ids.length
      ? scope.db
          .select({ id: runs.triggerId, n: count() })
          .from(runs)
          .where(scope.where(runs, inArray(runs.triggerId, ids), gte(runs.createdAt, since)))
          .groupBy(runs.triggerId)
      : [],
    ids.length
      ? scope.db
          .select({ id: runs.triggerId, at: max(runs.createdAt) })
          .from(runs)
          .where(scope.where(runs, inArray(runs.triggerId, ids), isNotNull(runs.triggerId)))
          .groupBy(runs.triggerId)
      : [],
  ]);
  return rows.map((r) => {
    const lastAt = last.find((x) => x.id === r.id)?.at;
    return {
      id: r.id,
      name: r.name,
      typeId: r.typeId,
      typeName: types.find((t) => t.id === r.typeId)?.name ?? null,
      condition: r.condition,
      destinationId: r.destinationId,
      destinationName: dests.find((d) => d.id === r.destinationId)?.name ?? null,
      enabled: r.enabled,
      fires: fires.find((x) => x.id === r.id)?.n ?? 0,
      lastFiredAt: lastAt ? new Date(lastAt).toISOString() : null,
      updatedAt: r.updatedAt.toISOString(),
    };
  });
}

export async function listTriggers(
  scope: WorkspaceScope,
  filter: { typeId?: string } = {},
): Promise<Trigger[]> {
  const rows = await scope.findMany(schema.triggers, {
    where: filter.typeId ? eq(schema.triggers.typeId, filter.typeId) : undefined,
    orderBy: desc(schema.triggers.createdAt),
  });
  return toTriggers(scope, rows);
}

async function getTrigger(scope: WorkspaceScope, id: string): Promise<Trigger> {
  const row = await scope.findById(schema.triggers, id);
  if (!row) throw new NotFoundError("Trigger not found");
  const [t] = await toTriggers(scope, [row]);
  return t!;
}

type TriggerInput = {
  name: string;
  typeId: string;
  condition: string;
  destinationId: string;
  enabled?: boolean;
};

async function checkTrigger(scope: WorkspaceScope, input: TriggerInput) {
  if (!(await scope.findById(schema.typeDefs, input.typeId))) {
    throw new ValidationError("Type not found", [{ field: "typeId", message: "Not found" }]);
  }
  if (!(await scope.findById(schema.destinations, input.destinationId))) {
    throw new ValidationError("Destination not found", [
      { field: "destinationId", message: "Not found" },
    ]);
  }
  try {
    compileMapping(input.condition);
  } catch (e) {
    const err = e as MappingError;
    throw new ValidationError(`The condition isn't valid JSONata: ${err.message}`, [
      { field: "condition", message: err.message },
    ]);
  }
}

export async function createTrigger(scope: WorkspaceScope, input: TriggerInput): Promise<Trigger> {
  await checkTrigger(scope, input);
  const row = await scope.insert(schema.triggers, {
    name: input.name.trim(),
    typeId: input.typeId,
    condition: input.condition,
    destinationId: input.destinationId,
    enabled: input.enabled ?? true,
  });
  return getTrigger(scope, row.id);
}

export async function updateTrigger(
  scope: WorkspaceScope,
  id: string,
  input: TriggerInput,
): Promise<Trigger> {
  if (!(await scope.findById(schema.triggers, id))) throw new NotFoundError("Trigger not found");
  await checkTrigger(scope, input);
  await scope.update(schema.triggers, id, {
    name: input.name.trim(),
    typeId: input.typeId,
    condition: input.condition,
    destinationId: input.destinationId,
    ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
  });
  return getTrigger(scope, id);
}

export async function deleteTrigger(scope: WorkspaceScope, id: string): Promise<boolean> {
  if (!(await scope.delete(schema.triggers, id))) throw new NotFoundError("Trigger not found");
  return true;
}

// ---------- Evaluation ----------

type TriggerContext = {
  record: NonNullable<MappingContext["record"]>;
  previous: Record<string, unknown> | null;
  workspace: MappingContext["workspace"];
};

function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(truthy);
  if (value && typeof value === "object") return Object.keys(value).length > 0;
  return !!value;
}

async function matches(condition: string, context: TriggerContext): Promise<boolean> {
  return truthy(await evaluateMapping(condition, context, { timeoutMs: 500 }));
}

/** The test panel: the condition against a record as it is now. */
export async function testTrigger(
  scope: WorkspaceScope,
  input: { condition: string; recordId: string },
): Promise<{ context: Record<string, unknown>; matched: boolean | null; error: string | null }> {
  const ctx = await mappingContext(scope, { recordId: input.recordId });
  const context: TriggerContext = { record: ctx.record!, previous: null, workspace: ctx.workspace };
  try {
    return { context, matched: await matches(input.condition, context), error: null };
  } catch (e) {
    return { context, matched: null, error: (e as Error).message };
  }
}

/**
 * Called after a record is created (`before` null) or updated. Fires every enabled trigger of
 * the record's type whose condition just became true. Never throws.
 */
export async function fireTriggers(
  scope: WorkspaceScope,
  before: RecordItem | null,
  after: RecordItem,
  deps: DestinationDeps,
): Promise<string[]> {
  if (!after.typeId) return [];
  const fired: string[] = [];
  try {
    const triggers = await scope.findMany(schema.triggers, {
      where: and(eq(schema.triggers.typeId, after.typeId), eq(schema.triggers.enabled, true)),
    });
    if (!triggers.length) return [];
    const ctx = await mappingContext(scope, { recordId: after.id });
    const now: TriggerContext = {
      record: ctx.record!,
      previous: before?.data ?? null,
      workspace: ctx.workspace,
    };
    // The record as it was, for the "was it already true?" check.
    const then: TriggerContext | null = before
      ? {
          record: { ...ctx.record!, data: before.data, title: before.title },
          previous: null,
          workspace: ctx.workspace,
        }
      : null;
    for (const t of triggers) {
      try {
        if (!(await matches(t.condition, now))) continue;
        if (then && (await matches(t.condition, then))) continue;
        await sendToDestination(
          scope,
          {
            id: t.destinationId,
            recordId: after.id,
            via: { kind: "trigger", id: t.id, name: t.name },
          },
          deps,
        );
        fired.push(t.id);
      } catch (e) {
        console.error(`[triggers] "${t.name}" failed for record ${after.id}:`, e);
      }
    }
  } catch (e) {
    console.error(`[triggers] couldn't evaluate triggers for record ${after.id}:`, e);
  }
  return fired;
}
