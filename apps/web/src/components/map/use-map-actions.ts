/**
 * The map's edits, each through the ordinary procedure for the row that holds the
 * relationship: routes.update, rules.update/delete, triggers.update/delete, digests.update.
 * Updates are full replacements (PUT), so each one re-reads the row first.
 */
import type { Route, Rule, RuleOutcome } from "@scrapbook/contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

import type { ConnectIntent, DisconnectIntent } from "./model";

async function findRoute(id: string): Promise<Route> {
  const route = (await client.routes.list()).find((r) => r.id === id);
  if (!route) throw new Error("That category is gone; reload the map.");
  return route;
}

async function patchRoute(
  id: string,
  patch: { typeId?: string | null; destinationId?: string | null },
) {
  const r = await findRoute(id);
  return client.routes.update({
    id,
    label: r.label,
    description: r.description,
    examples: r.examples,
    parentId: r.parentId,
    typeId: r.typeId,
    destinationId: r.destinationId,
    recordMap: r.recordMap,
    autoApplyThreshold: r.autoApplyThreshold,
    position: r.position,
    ...patch,
  });
}

async function findRule(id: string): Promise<Rule> {
  const rule = (await client.rules.list()).find((r) => r.id === id);
  if (!rule) throw new Error("That rule is gone; reload the map.");
  return rule;
}

async function setRuleOutcome(rule: Rule, outcome: RuleOutcome) {
  return client.rules.update({
    id: rule.id,
    name: rule.name,
    priority: rule.priority,
    condition: rule.condition,
    enabled: rule.enabled,
    outcome,
  });
}

async function setTriggerDestination(id: string, destinationId: string) {
  const t = (await client.triggers.list({})).find((x) => x.id === id);
  if (!t) throw new Error("That trigger is gone; reload the map.");
  return client.triggers.update({
    id,
    name: t.name,
    typeId: t.typeId,
    condition: t.condition,
    enabled: t.enabled,
    destinationId,
  });
}

async function setDigestDestination(id: string, destinationId: string) {
  const d = (await client.digests.list()).find((x) => x.id === id);
  if (!d) throw new Error("That digest is gone; reload the map.");
  return client.digests.update({
    id,
    name: d.name,
    tileIds: d.tileIds,
    schedule: d.schedule,
    hour: d.hour,
    weekday: d.weekday,
    timeZone: d.timeZone,
    skipEmpty: d.skipEmpty,
    enabled: d.enabled,
    destinationId,
  });
}

/** Runs a drawn edge (everything but a new trigger, which has its own dialog). */
export async function applyConnect(intent: Exclude<ConnectIntent, { kind: "trigger" }>) {
  switch (intent.kind) {
    case "route-type":
      await patchRoute(intent.routeId, { typeId: intent.typeId });
      return;
    case "route-destination":
      await patchRoute(intent.routeId, { destinationId: intent.destinationId });
      return;
    case "trigger-destination":
      await setTriggerDestination(intent.triggerId, intent.destinationId);
      return;
    case "digest-destination":
      await setDigestDestination(intent.digestId, intent.destinationId);
      return;
    case "rule-route": {
      const rule = await findRule(intent.ruleId);
      const outcome: RuleOutcome =
        rule.outcome.kind === "route"
          ? { kind: "route", routeId: intent.routeId }
          : { kind: "narrow", routeIds: [...new Set([...rule.outcome.routeIds, intent.routeId])] };
      await setRuleOutcome(rule, outcome);
      return;
    }
  }
}

export async function applyDisconnect(intent: DisconnectIntent) {
  switch (intent.kind) {
    case "clear-route-type":
      await patchRoute(intent.routeId, { typeId: null });
      return;
    case "clear-route-destination":
      await patchRoute(intent.routeId, { destinationId: null });
      return;
    case "delete-trigger":
      await client.triggers.delete({ id: intent.triggerId });
      return;
    case "delete-rule":
      await client.rules.delete({ id: intent.ruleId });
      return;
    case "unnarrow": {
      const rule = await findRule(intent.ruleId);
      if (rule.outcome.kind !== "narrow") return;
      const routeIds = rule.outcome.routeIds.filter((id) => id !== intent.routeId);
      if (routeIds.length === 0) await client.rules.delete({ id: rule.id });
      else await setRuleOutcome(rule, { kind: "narrow", routeIds });
      return;
    }
  }
}

/** Refreshes the map and the lists its edits touch. */
export function useInvalidateMap() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all(
      [orpc.map, orpc.routes, orpc.rules, orpc.triggers, orpc.digests].map((api) =>
        queryClient.invalidateQueries({ queryKey: api.key() }),
      ),
    );
}

export function useMapMutation<T>(
  fn: (input: T) => Promise<unknown>,
  success: string | ((input: T) => string),
) {
  const invalidate = useInvalidateMap();
  return useMutation({
    mutationFn: fn,
    onSuccess: async (_, input) => {
      await invalidate();
      toast.success(typeof success === "string" ? success : success(input));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

export function useAddStarterRoutes() {
  return useMapMutation(() => client.routes.addStarter(), "Added the starter categories and rules");
}
