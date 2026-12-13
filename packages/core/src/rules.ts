/**
 * Rules (ADR 0010): deterministic, user-configured, always auto-applied. A rule is a JSONata
 * condition over the item's context plus an outcome: `route` decides the item outright,
 * `narrow` limits the candidate routes the LLM (or triage) chooses from.
 *
 * Rules run in priority order (lower first). The first matching `route` rule wins. Matching
 * `narrow` rules before it intersect the candidates; if that leaves exactly one leaf, it is
 * decided by the narrowing rules.
 */
import { MappingError, compileMapping, evaluateMapping } from "@scrapbook/connectors";
import type { Rule } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import { and, asc, count, eq, gte, inArray, isNotNull } from "drizzle-orm";

import { NotFoundError, ValidationError } from "./errors";
import { type RouteTree, loadRouteTree, outcomeRouteIds } from "./routes";
import type { WorkspaceScope } from "./scope";

type RuleRow = typeof schema.rules.$inferSelect;

/** What rule conditions see. */
export type RuleContext = {
  url: string | null;
  host: string | null;
  path: string | null;
  query: Record<string, string>;
  text: string | null;
  source: Record<string, unknown>;
  signals: Record<string, unknown>;
};

export function ruleContext(item: {
  url: string | null;
  text: string | null;
  source: Record<string, unknown>;
  signals: Record<string, unknown>;
}): RuleContext {
  let host: string | null = null;
  let path: string | null = null;
  const query: Record<string, string> = {};
  if (item.url) {
    try {
      const u = new URL(item.url);
      host = u.hostname.toLowerCase().replace(/^www\./, "");
      path = u.pathname;
      for (const [k, v] of u.searchParams) query[k] = v;
    } catch {
      // Not a URL: conditions see null host and path.
    }
  }
  return {
    url: item.url,
    host,
    path,
    query,
    text: item.text,
    source: item.source,
    signals: item.signals,
  };
}

/** JSONata truthiness, roughly: false, null, "", 0 and empty arrays/objects don't match. */
function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(truthy);
  if (value && typeof value === "object") return Object.keys(value).length > 0;
  return !!value;
}

export async function evaluateCondition(
  condition: string,
  context: RuleContext,
): Promise<{ matched: boolean; error: string | null }> {
  try {
    return {
      matched: truthy(await evaluateMapping(condition, context, { timeoutMs: 500 })),
      error: null,
    };
  } catch (e) {
    return { matched: false, error: (e as Error).message };
  }
}

export type RuleVerdict = {
  /** The rule that decided the item: a `route` rule, or the last narrowing rule. */
  ruleId: string | null;
  routeId: string | null;
  /** Leaf ids still possible. All leaves when nothing narrowed. */
  candidates: string[];
  /** Every rule that matched, in order. */
  matched: string[];
};

/** Applies the rules to a context. Rules with broken conditions are skipped. */
export async function evaluateRules(
  rules: RuleRow[],
  tree: RouteTree,
  context: RuleContext,
): Promise<RuleVerdict> {
  const ordered = rules
    .filter((r) => r.enabled)
    .sort((a, b) => a.priority - b.priority || a.createdAt.getTime() - b.createdAt.getTime());
  let candidates = tree.leaves.map((l) => l.id);
  let narrowedBy: string | null = null;
  const matched: string[] = [];
  for (const rule of ordered) {
    const targets = tree.expand(outcomeRouteIds(rule.outcome));
    if (!targets.length) continue; // Points only at deleted routes.
    if (!(await evaluateCondition(rule.condition, context)).matched) continue;
    matched.push(rule.id);
    if (rule.outcome.kind === "route") {
      // A route rule naming a group decides only when the group has one leaf.
      if (targets.length === 1) {
        return { ruleId: rule.id, routeId: targets[0]!, candidates: targets, matched };
      }
      candidates = intersect(candidates, targets);
      narrowedBy = rule.id;
      continue;
    }
    const next = intersect(candidates, targets);
    // Two rules that disagree entirely: keep the earlier narrowing.
    if (next.length) {
      candidates = next;
      narrowedBy = rule.id;
    }
  }
  if (narrowedBy && candidates.length === 1) {
    return { ruleId: narrowedBy, routeId: candidates[0]!, candidates, matched };
  }
  return { ruleId: narrowedBy, routeId: null, candidates, matched };
}

function intersect(a: string[], b: string[]): string[] {
  const keep = new Set(b);
  return a.filter((x) => keep.has(x));
}

// ---------- CRUD ----------

const HITS_WINDOW_DAYS = 30;

async function toRules(scope: WorkspaceScope, rows: RuleRow[]): Promise<Rule[]> {
  const since = new Date(Date.now() - HITS_WINDOW_DAYS * 86_400_000);
  const ids = rows.map((r) => r.id);
  const hits = ids.length
    ? await scope.db
        .select({ ruleId: schema.decisionLog.ruleId, n: count() })
        .from(schema.decisionLog)
        .where(
          scope.where(
            schema.decisionLog,
            and(
              isNotNull(schema.decisionLog.ruleId),
              inArray(schema.decisionLog.ruleId, ids),
              gte(schema.decisionLog.createdAt, since),
            ),
          ),
        )
        .groupBy(schema.decisionLog.ruleId)
    : [];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    priority: r.priority,
    condition: r.condition,
    outcome: r.outcome,
    enabled: r.enabled,
    hits: hits.find((h) => h.ruleId === r.id)?.n ?? 0,
    updatedAt: r.updatedAt.toISOString(),
  }));
}

export async function listRules(scope: WorkspaceScope): Promise<Rule[]> {
  const rows = await scope.findMany(schema.rules, {
    orderBy: [asc(schema.rules.priority), asc(schema.rules.createdAt)],
  });
  return toRules(scope, rows);
}

async function getRule(scope: WorkspaceScope, id: string): Promise<Rule> {
  const row = await scope.findById(schema.rules, id);
  if (!row) throw new NotFoundError("Rule not found");
  const [rule] = await toRules(scope, [row]);
  return rule!;
}

type RuleInput = {
  name: string;
  priority?: number;
  condition: string;
  outcome: schema.RuleOutcome;
  enabled?: boolean;
};

async function checkRule(scope: WorkspaceScope, input: RuleInput) {
  try {
    compileMapping(input.condition);
  } catch (e) {
    const err = e as MappingError;
    const at = err.position === undefined ? "" : ` (at character ${err.position})`;
    throw new ValidationError(`The condition isn't valid JSONata: ${err.message}${at}`, [
      { field: "condition", message: err.message },
    ]);
  }
  const tree = await loadRouteTree(scope);
  const ids = outcomeRouteIds(input.outcome);
  const missing = ids.filter((id) => !tree.byId.has(id));
  if (missing.length) {
    throw new ValidationError("The outcome names a route that doesn't exist", [
      { field: "outcome", message: "Unknown route" },
    ]);
  }
}

export async function createRule(scope: WorkspaceScope, input: RuleInput): Promise<Rule> {
  await checkRule(scope, input);
  const row = await scope.insert(schema.rules, {
    name: input.name.trim(),
    priority: input.priority ?? 100,
    condition: input.condition,
    outcome: input.outcome,
    enabled: input.enabled ?? true,
  });
  return getRule(scope, row.id);
}

export async function updateRule(
  scope: WorkspaceScope,
  id: string,
  input: RuleInput,
): Promise<Rule> {
  if (!(await scope.findById(schema.rules, id))) throw new NotFoundError("Rule not found");
  await checkRule(scope, input);
  await scope.update(schema.rules, id, {
    name: input.name.trim(),
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    condition: input.condition,
    outcome: input.outcome,
    ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
  });
  return getRule(scope, id);
}

export async function deleteRule(scope: WorkspaceScope, id: string): Promise<boolean> {
  if (!(await scope.delete(schema.rules, id))) throw new NotFoundError("Rule not found");
  return true;
}

/** A host rule ("remember for this host"), unless an identical one exists. */
export async function rememberHost(
  scope: WorkspaceScope,
  host: string,
  routeId: string,
  routeLabel: string,
): Promise<void> {
  const condition = `host = ${JSON.stringify(host)}`;
  const existing = await scope.findMany(schema.rules, {
    where: eq(schema.rules.condition, condition),
  });
  if (existing.some((r) => r.outcome.kind === "route" && r.outcome.routeId === routeId)) return;
  // Host rules run before the broader starter-style rules.
  await scope.insert(schema.rules, {
    name: `${host} → ${routeLabel}`,
    priority: 10,
    condition,
    outcome: { kind: "route", routeId },
  });
}

/** Rule test panel: a condition (optional) against a context, plus the saved rules' verdict. */
export async function testRules(
  scope: WorkspaceScope,
  context: RuleContext,
  condition?: string | null,
): Promise<{
  context: RuleContext;
  matched: boolean | null;
  error: string | null;
  outcome: { ruleId: string | null; routeId: string | null; candidates: string[] };
}> {
  let matched: boolean | null = null;
  let error: string | null = null;
  if (condition?.trim()) {
    const result = await evaluateCondition(condition, context);
    matched = result.error ? null : result.matched;
    error = result.error;
  }
  const verdict = await evaluateRules(
    await scope.findMany(schema.rules),
    await loadRouteTree(scope),
    context,
  );
  return {
    context,
    matched,
    error,
    outcome: { ruleId: verdict.ruleId, routeId: verdict.routeId, candidates: verdict.candidates },
  };
}
