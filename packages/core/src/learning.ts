/**
 * The learning loop over the decision log (ADR 0010):
 *
 * - **Rule suggestions:** hosts whose items keep landing on the same route get a one-click
 *   host rule.
 * - **Sightings:** "where have I seen this URL?" across the owner's workspaces.
 * - **Evals:** replay hand-made decisions (the ground truth) against a model before
 *   switching to it.
 */
import type { ClassifierEval, RuleSuggestion, Sighting } from "@scrapbook/contract";
import { type Database, schema } from "@scrapbook/db";
import { hostOf } from "@scrapbook/signals";
import { and, desc, eq, gte, inArray, or, sql } from "drizzle-orm";

import { type LlmConfig, classifyWithLlm } from "./classifier";
import { NotFoundError, ValidationError } from "./errors";
import { DEFAULT_AUTO_APPLY_THRESHOLD, recentHistory } from "./inbox";
import { type JobRuntime, defineJob } from "./jobs";
import { loadRouteTree } from "./routes";
import { evaluateRules, ruleContext } from "./rules";
import { WorkspaceScope } from "./scope";
import { listWorkspaces } from "./workspaces";

async function workspaceRow(db: Database, id: string) {
  const [ws] = await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, id));
  if (!ws) throw new NotFoundError("Workspace not found");
  return ws;
}

// ---------- Rule suggestions ----------

const SUGGEST_WINDOW_DAYS = 90;
const SUGGEST_MIN_ITEMS = 3;
const SUGGEST_MIN_AGREEMENT = 0.8;

export const suggestionKey = (host: string, routeId: string) => `host:${host}→${routeId}`;

/**
 * Hosts whose items were filed (by hand, or by a confident LLM pick) to the same route at
 * least 3 times with 80% agreement, where no rule decides them yet.
 */
export async function ruleSuggestions(scope: WorkspaceScope): Promise<RuleSuggestion[]> {
  const d = schema.decisionLog;
  const since = new Date(Date.now() - SUGGEST_WINDOW_DAYS * 86_400_000);
  const rows = await scope.findMany(d, {
    where: and(
      gte(d.createdAt, since),
      eq(d.finalKind, "route"),
      inArray(d.decidedBy, ["user", "llm"]),
    ),
    orderBy: desc(d.createdAt),
  });
  const itemIds = [...new Set(rows.flatMap((r) => (r.inboxItemId ? [r.inboxItemId] : [])))];
  if (!itemIds.length) return [];
  const [items, tree, rules, ws] = await Promise.all([
    scope.findMany(schema.inboxItems, { where: inArray(schema.inboxItems.id, itemIds) }),
    loadRouteTree(scope),
    scope.findMany(schema.rules),
    workspaceRow(scope.db, scope.workspaceId),
  ]);
  const dismissed = new Set(ws.settings.dismissedRuleSuggestions ?? []);

  // The latest decision per item is what the item ended up as.
  type Filed = { routeId: string; at: Date; item: (typeof items)[number] };
  const byHost = new Map<string, Filed[]>();
  const seen = new Set<string>();
  for (const r of rows) {
    if (!r.inboxItemId || seen.has(r.inboxItemId) || !r.finalRouteId) continue;
    seen.add(r.inboxItemId);
    const item = items.find((i) => i.id === r.inboxItemId);
    const host = hostOf(item?.normalizedUrl ?? item?.url);
    if (!item || !host || !tree.byId.has(r.finalRouteId)) continue;
    byHost.set(host, [
      ...(byHost.get(host) ?? []),
      { routeId: r.finalRouteId, at: r.createdAt, item },
    ]);
  }

  const out: RuleSuggestion[] = [];
  for (const [host, filed] of byHost) {
    const counts = new Map<string, number>();
    for (const f of filed) counts.set(f.routeId, (counts.get(f.routeId) ?? 0) + 1);
    const [routeId, count] = [...counts].sort((a, b) => b[1] - a[1])[0]!;
    if (count < SUGGEST_MIN_ITEMS || count / filed.length < SUGGEST_MIN_AGREEMENT) continue;
    const key = suggestionKey(host, routeId);
    if (dismissed.has(key)) continue;
    // Skip when today's rules already decide this host's latest item.
    const latest = filed[0]!.item;
    const verdict = await evaluateRules(
      rules,
      tree,
      ruleContext({
        url: latest.normalizedUrl ?? latest.url,
        text: latest.text,
        source: latest.source,
        signals: latest.signals,
      }),
    );
    if (verdict.routeId) continue;
    const path = tree.path(routeId);
    out.push({
      key,
      host,
      routeId,
      routePath: path,
      count,
      total: filed.length,
      rule: {
        name: `${host} → ${path.at(-1) ?? "?"}`,
        condition: `host = ${JSON.stringify(host)}`,
        outcome: { kind: "route", routeId },
      },
      lastAt: filed[0]!.at.toISOString(),
    });
  }
  return out.sort((a, b) => b.count - a.count || b.lastAt.localeCompare(a.lastAt));
}

export async function dismissRuleSuggestion(scope: WorkspaceScope, key: string): Promise<void> {
  const ws = await workspaceRow(scope.db, scope.workspaceId);
  const list = [...new Set([...(ws.settings.dismissedRuleSuggestions ?? []), key])].slice(-500);
  await scope.db
    .update(schema.workspaces)
    .set({ settings: { ...ws.settings, dismissedRuleSuggestions: list } })
    .where(eq(schema.workspaces.id, scope.workspaceId));
}

// ---------- Sightings ----------

const SIGHTINGS_PER_KIND = 20;

/**
 * Other inbox items, records and sends with this item's URL, in every workspace of the
 * owner except ones hidden from search (the current one is always included).
 */
export async function sightings(scope: WorkspaceScope, itemId: string): Promise<Sighting[]> {
  const item = await scope.findById(schema.inboxItems, itemId);
  if (!item) throw new NotFoundError("Inbox item not found");
  const urls = [...new Set([item.normalizedUrl, item.url].filter((u): u is string => !!u))];
  if (!urls.length) return [];
  const current = await workspaceRow(scope.db, scope.workspaceId);
  const workspaces = (await listWorkspaces(scope.db, current.ownerId)).filter(
    (w) => w.id === current.id || !w.settings.hiddenFromSearch,
  );
  const out: Sighting[] = [];
  for (const ws of workspaces) {
    const s = new WorkspaceScope(scope.db, ws.id);
    const base = { workspaceId: ws.id, workspaceName: ws.name };
    const it = schema.inboxItems;
    const r = schema.records;
    const runs = schema.actionRuns;
    const urlJson = sql`jsonb_build_object('u', ${sql`array_to_json(${sql.param(urls)}::text[])`})`;
    const [inbox, records, sends] = await Promise.all([
      s.findMany(it, {
        where: and(
          or(inArray(it.normalizedUrl, urls), inArray(it.url, urls)),
          sql`${it.id} <> ${item.id}`,
        ),
        orderBy: desc(it.createdAt),
        limit: SIGHTINGS_PER_KIND,
      }),
      s.findMany(r, {
        // Any string value in the record equal to the URL, or the capture's source URL.
        where: or(
          sql`jsonb_path_exists(${r.data}, '$.** ? (@ == $u[*])', ${urlJson})`,
          inArray(sql`${r.source}->>'url'`, urls),
        ),
        orderBy: desc(r.updatedAt),
        limit: SIGHTINGS_PER_KIND,
      }),
      s.findMany(runs, {
        where: inArray(sql`${runs.trigger}->>'url'`, urls),
        orderBy: desc(runs.createdAt),
        limit: SIGHTINGS_PER_KIND,
      }),
    ]);
    for (const x of inbox) {
      const title = (x.signals as { title?: string }).title ?? x.normalizedUrl ?? x.url;
      out.push({
        ...base,
        kind: "inbox",
        id: x.id,
        title,
        status: x.status,
        at: x.createdAt.toISOString(),
      });
    }
    for (const x of records) {
      out.push({
        ...base,
        kind: "record",
        id: x.id,
        title: x.title,
        status: null,
        at: x.updatedAt.toISOString(),
      });
    }
    for (const x of sends) {
      out.push({
        ...base,
        kind: "run",
        id: x.id,
        title: x.destinationName,
        status: x.status,
        at: x.createdAt.toISOString(),
      });
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

// ---------- Evals ----------

export const EVAL_JOB = "classifier.eval";

type EvalRow = typeof schema.classifierEvals.$inferSelect;
type EvalCase = ClassifierEval["cases"][number];

async function toEval(scope: WorkspaceScope, row: EvalRow): Promise<ClassifierEval> {
  const tree = await loadRouteTree(scope);
  const cases = row.cases as EvalCase[];
  const perRoute = new Map<string, { total: number; correct: number }>();
  for (const c of cases) {
    const p = perRoute.get(c.expectedRouteId) ?? { total: 0, correct: 0 };
    p.total++;
    if (c.correct) p.correct++;
    perRoute.set(c.expectedRouteId, p);
  }
  const confident = cases.filter((c) => (c.confidence ?? -1) >= row.threshold);
  return {
    id: row.id,
    model: row.model,
    status: row.status as ClassifierEval["status"],
    total: row.decisionIds.length,
    done: cases.length,
    correct: cases.filter((c) => c.correct).length,
    threshold: row.threshold,
    confident: confident.length,
    confidentCorrect: confident.filter((c) => c.correct).length,
    perRoute: [...perRoute].map(([routeId, v]) => ({
      routeId,
      path: tree.byId.has(routeId) ? tree.path(routeId) : ["(deleted route)"],
      ...v,
    })),
    cases,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

export async function listEvals(scope: WorkspaceScope): Promise<Omit<ClassifierEval, "cases">[]> {
  const rows = await scope.findMany(schema.classifierEvals, {
    orderBy: desc(schema.classifierEvals.createdAt),
    limit: 50,
  });
  return Promise.all(
    rows.map(async (r) => {
      const { cases: _c, ...rest } = await toEval(scope, r);
      return rest;
    }),
  );
}

export async function getEval(scope: WorkspaceScope, id: string): Promise<ClassifierEval> {
  const row = await scope.findById(schema.classifierEvals, id);
  if (!row) throw new NotFoundError("Eval not found");
  return toEval(scope, row);
}

export type EvalDeps = { llm?: LlmConfig | null; jobs?: JobRuntime };

/**
 * Picks the latest hand-made route decisions that had a real choice (2+ candidates) and
 * queues their replay against `model` (default: the server's classifier model).
 */
export async function startEval(
  scope: WorkspaceScope,
  input: { model?: string; limit?: number },
  deps: EvalDeps,
): Promise<ClassifierEval> {
  if (!deps.llm) {
    throw new ValidationError("Evals need the LLM step: set OPENROUTER_API_KEY on the server");
  }
  const d = schema.decisionLog;
  const rows = await scope.findMany(d, {
    where: and(
      eq(d.decidedBy, "user"),
      eq(d.finalKind, "route"),
      sql`jsonb_array_length(${d.candidates}) > 1`,
    ),
    orderBy: desc(d.createdAt),
    limit: 2_000,
  });
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const r of rows) {
    if (!r.inboxItemId || seen.has(r.inboxItemId)) continue;
    seen.add(r.inboxItemId);
    ids.push(r.id);
    if (ids.length >= (input.limit ?? 50)) break;
  }
  if (!ids.length) {
    throw new ValidationError("Nothing to replay yet: decide a few items in triage first");
  }
  const ws = await workspaceRow(scope.db, scope.workspaceId);
  const row = await scope.insert(schema.classifierEvals, {
    model: input.model?.trim() || deps.llm.model,
    threshold: ws.settings.autoApplyThreshold ?? DEFAULT_AUTO_APPLY_THRESHOLD,
    decisionIds: ids,
  });
  if (deps.jobs) {
    await deps.jobs.send(EVAL_JOB, { workspaceId: scope.workspaceId, evalId: row.id });
  } else {
    await runEval(scope, row.id, deps.llm);
  }
  return getEval(scope, row.id);
}

/** Replays each decision with the prompt the inbox would build today. */
export async function runEval(scope: WorkspaceScope, id: string, llm: LlmConfig): Promise<void> {
  const row = await scope.findById(schema.classifierEvals, id);
  if (!row || row.status === "done") return;
  await scope.update(schema.classifierEvals, id, { status: "running" });
  try {
    const tree = await loadRouteTree(scope);
    const decisions = await scope.findMany(schema.decisionLog, {
      where: inArray(schema.decisionLog.id, row.decisionIds),
    });
    const items = await scope.findMany(schema.inboxItems, {
      where: inArray(
        schema.inboxItems.id,
        decisions.flatMap((x) => (x.inboxItemId ? [x.inboxItemId] : [])),
      ),
    });
    const cases = [...(row.cases as EvalCase[])];
    const doneIds = new Set(cases.map((c) => c.decisionId));
    for (const decisionId of row.decisionIds) {
      if (doneIds.has(decisionId)) continue; // Resumed after a crash.
      const d = decisions.find((x) => x.id === decisionId);
      const item = items.find((i) => i.id === d?.inboxItemId);
      const candidates = (d?.candidates ?? []).filter((c) => tree.byId.has(c));
      const signals = d?.signals ?? {};
      const base = {
        decisionId,
        url: item?.normalizedUrl ?? item?.url ?? null,
        title: (signals as { title?: string }).title ?? null,
        expectedRouteId: d?.finalRouteId ?? "",
      };
      if (!d?.finalRouteId || !tree.byId.has(d.finalRouteId) || candidates.length < 2) {
        cases.push({
          ...base,
          expectedRouteId: d?.finalRouteId ?? decisionId,
          predictedRouteId: null,
          confidence: null,
          correct: false,
          error: "Skipped: the routes involved were deleted",
        });
      } else {
        const result = await classifyWithLlm(
          scope,
          {
            url: base.url,
            text: item?.text ?? null,
            signals,
            candidates: candidates.map((cid) => {
              const r = tree.byId.get(cid)!;
              return {
                key: r.key,
                path: tree.path(r.id),
                description: r.description,
                examples: r.examples,
              };
            }),
            history: await recentHistory(scope, tree, candidates, {
              before: d.createdAt,
              excludeItemId: d.inboxItemId,
            }),
          },
          { ...llm, model: row.model },
          "eval",
        );
        const predicted = result.choice
          ? (candidates.find((cid) => tree.byId.get(cid)!.key === result.choice!.key) ?? null)
          : null;
        cases.push({
          ...base,
          predictedRouteId: predicted,
          confidence: result.choice?.confidence ?? null,
          correct: predicted === d.finalRouteId,
          error: result.error,
        });
      }
      await scope.update(schema.classifierEvals, id, { cases });
    }
    await scope.update(schema.classifierEvals, id, { status: "done", finishedAt: new Date() });
  } catch (e) {
    await scope.update(schema.classifierEvals, id, {
      status: "failed",
      error: (e as Error).message,
      finishedAt: new Date(),
    });
  }
}

export function evalJob(
  scopeFor: (workspaceId: string) => WorkspaceScope,
  deps: { llm?: LlmConfig | null },
) {
  return defineJob<{ workspaceId: string; evalId: string }, { ok: boolean }>({
    name: EVAL_JOB,
    retryLimit: 0,
    handler: async (job) => {
      if (!deps.llm) return { ok: false };
      await runEval(scopeFor(job.data.workspaceId), job.data.evalId, deps.llm);
      return { ok: true };
    },
  });
}
