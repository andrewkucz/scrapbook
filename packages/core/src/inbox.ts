/**
 * The URL inbox (ADR 0005) and the classifier cascade (ADR 0010):
 *
 *   capture → normalize (short links, tracking params, dedupe) → signals → rules
 *           → LLM (only when several candidates remain) → apply, or triage
 *
 * Capture is a single insert and never fails; everything else runs in the `inbox.process`
 * job. Rules always auto-apply. LLM picks auto-apply at or above the route's (or the
 * workspace's) threshold, unless the route's destination requires approval. Every decision
 * is written to `decision_log`.
 */
import { evaluateMapping } from "@scrapbook/connectors";
import type {
  Decision,
  InboxItem,
  InboxStatus,
  Proposal,
  Suggestion,
  TriageDecision,
} from "@scrapbook/contract";
import { type Database, schema } from "@scrapbook/db";
import type { FieldDef, TypeSettings } from "@scrapbook/fields";
import {
  type FetchFn,
  collectSignals,
  extractUrl,
  hostOf,
  normalizeCapturedUrl,
  resolveShortLink,
} from "@scrapbook/signals";
import { and, asc, count, desc, eq, gte, ilike, inArray, lt, ne, or } from "drizzle-orm";

import { type LlmConfig, classifyWithLlm } from "./classifier";
import { type DestinationDeps, sendToDestination } from "./destinations";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { defineJob } from "./jobs";
import { createRecord } from "./records";
import { type RouteRow, type RouteTree, automaticRecordMap, loadRouteTree } from "./routes";
import { evaluateRules, rememberHost, ruleContext } from "./rules";
import { WorkspaceScope } from "./scope";
import { fireTriggers } from "./triggers";
import { queueAutoEnrich } from "./auto-enrich";
import { getWorkspace, listWorkspaces } from "./workspaces";

export const INBOX_PROCESS_JOB = "inbox.process";
export const DEFAULT_AUTO_APPLY_THRESHOLD = 0.6;
/** How many past hand-made choices the LLM sees. */
const HISTORY_EXAMPLES = 6;

export type InboxDeps = DestinationDeps & {
  /** The LLM step; null/undefined = AI unavailable on this server. */
  llm?: LlmConfig | null;
  /** Fetch for short links and signals (tests pass a fake). */
  webFetch?: FetchFn;
};

type ItemRow = typeof schema.inboxItems.$inferSelect;
type StoredSuggestion = Suggestion;

const OPEN: InboxStatus[] = ["new", "triage", "failed"];
const STATUSES: InboxStatus[] = ["new", "triage", "done", "failed", "dismissed"];

// ---------- Reading ----------

async function toItems(scope: WorkspaceScope, rows: ItemRow[]): Promise<InboxItem[]> {
  const runIds = rows.flatMap((r) => (r.runId ? [r.runId] : []));
  const dupIds = rows.flatMap((r) => (r.duplicateOfId ? [r.duplicateOfId] : []));
  const [runs, dups] = await Promise.all([
    runIds.length
      ? scope.findMany(schema.actionRuns, { where: inArray(schema.actionRuns.id, runIds) })
      : [],
    dupIds.length
      ? scope.findMany(schema.inboxItems, { where: inArray(schema.inboxItems.id, dupIds) })
      : [],
  ]);
  return rows.map((r) => {
    const signals = r.signals as InboxItem["signals"];
    const dup = dups.find((d) => d.id === r.duplicateOfId);
    return {
      id: r.id,
      url: r.url,
      normalizedUrl: r.normalizedUrl,
      host: hostOf(r.normalizedUrl ?? r.url),
      text: r.text,
      title:
        (typeof signals.title === "string" && signals.title) ||
        r.normalizedUrl ||
        r.url ||
        r.text?.slice(0, 200) ||
        null,
      source: r.source,
      status: r.status as InboxStatus,
      signals,
      candidates: r.candidates,
      suggestion: (r.suggestion as StoredSuggestion | null) ?? null,
      routeId: r.routeId,
      recordId: r.recordId,
      runId: r.runId,
      runStatus: runs.find((x) => x.id === r.runId)?.status ?? null,
      error: r.error,
      duplicateOf: dup
        ? { id: dup.id, status: dup.status as InboxStatus, createdAt: dup.createdAt.toISOString() }
        : null,
      otherWorkspace: (r.otherWorkspace as InboxItem["otherWorkspace"]) ?? null,
      proposal: (r.proposal as Proposal | null) ?? null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  });
}

async function requireItem(scope: WorkspaceScope, id: string): Promise<ItemRow> {
  const row = await scope.findById(schema.inboxItems, id);
  if (!row) throw new NotFoundError("Inbox item not found");
  return row;
}

export async function getInboxItem(scope: WorkspaceScope, id: string): Promise<InboxItem> {
  const [item] = await toItems(scope, [await requireItem(scope, id)]);
  return item!;
}

async function statusCounts(scope: WorkspaceScope): Promise<Record<InboxStatus, number>> {
  const rows = await scope.db
    .select({ status: schema.inboxItems.status, n: count() })
    .from(schema.inboxItems)
    .where(scope.where(schema.inboxItems))
    .groupBy(schema.inboxItems.status);
  const out = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<InboxStatus, number>;
  for (const r of rows) if (r.status in out) out[r.status as InboxStatus] = r.n;
  return out;
}

export async function listInbox(
  scope: WorkspaceScope,
  query: {
    status?: InboxStatus | "open" | "all";
    search?: string;
    limit?: number;
    offset?: number;
  } = {},
): Promise<{ items: InboxItem[]; total: number; counts: Record<InboxStatus, number> }> {
  const t = schema.inboxItems;
  const status = query.status ?? "open";
  const search = query.search?.trim();
  const where = and(
    status === "all"
      ? undefined
      : status === "open"
        ? inArray(t.status, OPEN)
        : eq(t.status, status),
    search
      ? or(
          ilike(t.url, `%${search}%`),
          ilike(t.text, `%${search}%`),
          ilike(t.normalizedUrl, `%${search}%`),
        )
      : undefined,
  );
  const [rows, [total], counts] = await Promise.all([
    scope.findMany(t, {
      where,
      orderBy: desc(t.createdAt),
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    }),
    scope.db.select({ n: count() }).from(t).where(scope.where(t, where)),
    statusCounts(scope),
  ]);
  return { items: await toItems(scope, rows), total: total?.n ?? 0, counts };
}

// ---------- Capture ----------

/** The earliest other item with the same normalized URL. */
async function findDuplicate(
  scope: WorkspaceScope,
  normalizedUrl: string | null,
  exceptId: string | null,
): Promise<ItemRow | null> {
  if (!normalizedUrl) return null;
  const t = schema.inboxItems;
  const [row] = await scope.findMany(t, {
    where: and(eq(t.normalizedUrl, normalizedUrl), exceptId ? ne(t.id, exceptId) : undefined),
    orderBy: asc(t.createdAt),
    limit: 1,
  });
  return row ?? null;
}

async function enqueueProcess(scope: WorkspaceScope, id: string, deps: InboxDeps) {
  if (deps.jobs) {
    await deps.jobs.send(INBOX_PROCESS_JOB, { workspaceId: scope.workspaceId, itemId: id });
  } else {
    await processInboxItem(scope, id, deps);
  }
}

/**
 * Captures a URL (or text containing one). One insert plus a queued job: this is what the
 * share sheet waits on, so it stays fast and never fails for well-formed input.
 */
export async function captureInboxItem(
  scope: WorkspaceScope,
  input: {
    url?: string | null;
    text?: string | null;
    source?: Record<string, unknown>;
    /** Take the url from the text when none is given (default). Email turns this off. */
    urlFromText?: boolean;
  },
  deps: InboxDeps,
): Promise<InboxItem> {
  const text = input.text?.trim() || null;
  const rawUrl =
    extractUrl(input.url?.trim() || null) ??
    (input.url?.trim() || null) ??
    (input.urlFromText === false ? null : extractUrl(text));
  if (!rawUrl && !text) throw new ValidationError("Send a url or text");
  const normalizedUrl = rawUrl ? normalizeCapturedUrl(rawUrl) : null;
  const duplicate = await findDuplicate(scope, normalizedUrl, null);
  const row = await scope.insert(schema.inboxItems, {
    url: rawUrl,
    normalizedUrl,
    text,
    source: { kind: "api", ...input.source },
    status: "new",
    duplicateOfId: duplicate?.id ?? null,
  });
  try {
    await enqueueProcess(scope, row.id, deps);
  } catch (e) {
    // The item is saved; processing can be retried from the UI.
    await scope.update(schema.inboxItems, row.id, {
      status: "triage",
      error: `Couldn't start processing: ${(e as Error).message}`,
    });
  }
  return getInboxItem(scope, row.id);
}

// ---------- Processing ----------

type WorkspaceRow = typeof schema.workspaces.$inferSelect;

async function workspaceOf(scope: WorkspaceScope): Promise<WorkspaceRow> {
  const [ws] = await scope.db
    .select()
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, scope.workspaceId));
  if (!ws) throw new NotFoundError("Workspace not found");
  return ws;
}

/** Recent hand-made choices among these routes, for the LLM prompt. */
export async function recentHistory(
  scope: WorkspaceScope,
  tree: RouteTree,
  candidates: string[],
  /** Evals replay a past decision: only earlier choices, never the item itself. */
  opts: { before?: Date; excludeItemId?: string | null } = {},
): Promise<{ item: string; path: string[] }[]> {
  const d = schema.decisionLog;
  const rows = await scope.findMany(d, {
    where: and(
      eq(d.decidedBy, "user"),
      eq(d.finalKind, "route"),
      inArray(d.finalRouteId, candidates),
      opts.before ? lt(d.createdAt, opts.before) : undefined,
      opts.excludeItemId ? ne(d.inboxItemId, opts.excludeItemId) : undefined,
    ),
    orderBy: desc(d.createdAt),
    limit: HISTORY_EXAMPLES * 3,
  });
  const itemIds = rows.flatMap((r) => (r.inboxItemId ? [r.inboxItemId] : []));
  const items = itemIds.length
    ? await scope.findMany(schema.inboxItems, { where: inArray(schema.inboxItems.id, itemIds) })
    : [];
  const out: { item: string; path: string[] }[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const item = items.find((i) => i.id === r.inboxItemId);
    const title = (r.signals as { title?: string }).title;
    const label = [title, item?.normalizedUrl ?? item?.url].filter(Boolean).join(" — ");
    if (!label || seen.has(label) || !r.finalRouteId) continue;
    seen.add(label);
    out.push({ item: label, path: tree.path(r.finalRouteId) });
    if (out.length >= HISTORY_EXAMPLES) break;
  }
  return out;
}

/**
 * A rule in another of the owner's workspaces that matches an item no rule here matched:
 * the item probably belongs there.
 */
async function otherWorkspaceMatch(
  scope: WorkspaceScope,
  workspace: WorkspaceRow,
  context: ReturnType<typeof ruleContext>,
): Promise<{ id: string; name: string; ruleName: string } | null> {
  for (const other of await listWorkspaces(scope.db, workspace.ownerId)) {
    if (other.id === workspace.id) continue;
    const otherScope = new WorkspaceScope(scope.db, other.id);
    const rules = await otherScope.findMany(schema.rules);
    if (!rules.length) continue;
    const verdict = await evaluateRules(rules, await loadRouteTree(otherScope), context);
    const ruleId = verdict.matched[0];
    if (ruleId) {
      const rule = rules.find((r) => r.id === ruleId)!;
      return { id: other.id, name: other.name, ruleName: rule.name };
    }
  }
  return null;
}

async function logDecision(
  scope: WorkspaceScope,
  entry: Omit<typeof schema.decisionLog.$inferInsert, "workspaceId" | "id">,
) {
  await scope.insert(schema.decisionLog, entry);
}

/**
 * Runs the cascade for one item. Never throws for item-level problems: anything that goes
 * wrong leaves the item in triage with an error, so it can be decided by hand.
 */
export async function processInboxItem(
  scope: WorkspaceScope,
  id: string,
  deps: InboxDeps,
): Promise<InboxItem | null> {
  const item = await scope.findById(schema.inboxItems, id);
  // Decided (or deleted) while queued.
  if (!item || item.status !== "new") return item ? getInboxItem(scope, id) : null;
  try {
    return await runCascade(scope, item, deps);
  } catch (e) {
    await scope.update(schema.inboxItems, id, {
      status: "triage",
      error: `Processing failed: ${(e as Error).message}`,
    });
    return getInboxItem(scope, id);
  }
}

async function runCascade(scope: WorkspaceScope, item: ItemRow, deps: InboxDeps) {
  const errors: { source: string; message: string }[] = [];

  // 1. Normalize: follow short links, strip tracking, dedupe.
  let url = item.url;
  let resolvedUrl: string | null = null;
  if (url) {
    try {
      const resolved = await resolveShortLink(url, { fetch: deps.webFetch });
      if (resolved !== url) resolvedUrl = resolved;
    } catch (e) {
      errors.push({ source: "short-link", message: (e as Error).message });
    }
  }
  const normalizedUrl = url
    ? (normalizeCapturedUrl(resolvedUrl ?? url) ?? item.normalizedUrl)
    : null;
  url = normalizedUrl ?? url;
  const duplicate = await findDuplicate(scope, normalizedUrl, item.id);

  // 2. Signals (never fail).
  let signals: Record<string, unknown> = {};
  if (url && /^https?:\/\//.test(url)) {
    const collected = await collectSignals(url, { fetch: deps.webFetch });
    signals = { ...collected };
  }
  if (resolvedUrl) signals.resolvedUrl = resolvedUrl;
  if (errors.length) signals.errors = [...errors, ...((signals.errors as typeof errors) ?? [])];

  // 3. Rules.
  const [workspace, tree, rules] = await Promise.all([
    workspaceOf(scope),
    loadRouteTree(scope),
    scope.findMany(schema.rules),
  ]);
  const context = ruleContext({ url, text: item.text, source: item.source, signals });
  const verdict = await evaluateRules(rules, tree, context);
  const base = {
    normalizedUrl,
    signals,
    candidates: verdict.candidates,
    duplicateOfId: duplicate?.id ?? null,
    error: null,
  };

  const triage = async (
    suggestion: StoredSuggestion | null,
    extra: Partial<typeof schema.inboxItems.$inferInsert> = {},
  ) => {
    const otherWorkspace = verdict.matched.length
      ? null
      : await otherWorkspaceMatch(scope, workspace, context);
    await scope.update(schema.inboxItems, item.id, {
      ...base,
      status: "triage",
      suggestion,
      otherWorkspace,
      ...extra,
    });
    return getInboxItem(scope, item.id);
  };

  /** Applies an automatic pick, unless it needs a person (approval, or a likely duplicate). */
  const autoApply = async (suggestion: StoredSuggestion) => {
    const route = tree.byId.get(suggestion.routeId)!;
    const dest = route.destinationId
      ? await scope.findById(schema.destinations, route.destinationId)
      : null;
    const needsApproval = !!dest?.requireApproval;
    const pick = { ...suggestion, needsApproval };
    if (needsApproval || duplicate) return triage(pick);
    await scope.update(schema.inboxItems, item.id, {
      ...base,
      suggestion: pick,
      otherWorkspace: null,
    });
    return applyDecision(scope, item.id, route, deps);
  };

  // 3a. A rule decided.
  if (verdict.routeId) {
    const suggestion: StoredSuggestion = {
      routeId: verdict.routeId,
      confidence: 1,
      reason: `Rule "${rules.find((r) => r.id === verdict.ruleId)?.name ?? "?"}"`,
      decidedBy: "rule",
      ruleId: verdict.ruleId,
      needsApproval: false,
    };
    await logDecision(scope, {
      inboxItemId: item.id,
      signals,
      candidates: verdict.candidates,
      suggestion: { routeId: verdict.routeId, confidence: 1, reason: suggestion.reason },
      decidedBy: "rule",
      ruleId: verdict.ruleId,
      finalRouteId: verdict.routeId,
      finalKind: "route",
    });
    return autoApply(suggestion);
  }

  // 4. LLM, when allowed and there's a choice to make.
  const aiOn = workspace.settings.aiEnabled !== false && !!deps.llm;
  if (!aiOn || verdict.candidates.length === 0) return triage(null);

  const candidates = verdict.candidates.map((id) => tree.byId.get(id)!);
  const result = await classifyWithLlm(
    scope,
    {
      url,
      text: item.text,
      signals,
      candidates: candidates.map((r) => ({
        key: r.key,
        path: tree.path(r.id),
        description: r.description,
        examples: r.examples,
      })),
      history: await recentHistory(scope, tree, verdict.candidates),
    },
    deps.llm!,
  );
  if (!result.choice) {
    return triage(null, { error: result.error });
  }
  const route = candidates.find((r) => r.key === result.choice!.key)!;
  const threshold =
    route.autoApplyThreshold ??
    workspace.settings.autoApplyThreshold ??
    DEFAULT_AUTO_APPLY_THRESHOLD;
  const confident = result.choice.confidence >= threshold;
  const suggestion: StoredSuggestion = {
    routeId: route.id,
    confidence: result.choice.confidence,
    reason: result.choice.reason || null,
    decidedBy: "llm",
    ruleId: verdict.ruleId,
    needsApproval: false,
  };
  await logDecision(scope, {
    inboxItemId: item.id,
    signals,
    candidates: verdict.candidates,
    suggestion: {
      routeId: route.id,
      confidence: result.choice.confidence,
      reason: result.choice.reason,
    },
    model: result.model,
    decidedBy: "llm",
    ruleId: verdict.ruleId,
    finalRouteId: confident ? route.id : null,
    finalKind: confident ? "route" : "triage",
    aiCallId: result.aiCallId,
  });
  return confident ? autoApply(suggestion) : triage(suggestion);
}

// ---------- Applying ----------

function compact(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).filter(([, v]) => v !== null && v !== undefined && v !== ""),
  );
}

/** "Just save": an untyped record with what we know. */
function untypedData(item: ItemRow): Record<string, unknown> {
  const s = item.signals as Record<string, unknown>;
  const url = item.normalizedUrl ?? item.url;
  return compact({
    title: s.title ?? (url ? null : item.text?.slice(0, 200)),
    url,
    image: s.image,
    description: s.caption ?? s.description,
    text: item.text && item.text !== item.url ? item.text : null,
  });
}

async function createRecordFor(
  scope: WorkspaceScope,
  item: ItemRow,
  route: RouteRow | null,
  deps: InboxDeps,
): Promise<string> {
  const source = { kind: "inbox", inboxItemId: item.id, url: item.normalizedUrl ?? item.url };
  if (!route?.typeId) {
    const record = await createRecord(scope, { typeId: null, data: untypedData(item), source });
    return record.id;
  }
  const type = await scope.findById(schema.typeDefs, route.typeId);
  if (!type) throw new ValidationError(`The route's type no longer exists`);
  const mapping =
    route.recordMap ?? automaticRecordMap(type.fields as FieldDef[], type.settings as TypeSettings);
  const url = item.normalizedUrl ?? item.url;
  const data = await evaluateMapping(mapping, {
    url,
    signals: item.signals,
    item: { id: item.id, url, text: item.text, source: item.source },
  });
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new ValidationError("The route's record mapping must produce an object");
  }
  const record = await createRecord(scope, {
    typeId: type.id,
    data: compact(data as Record<string, unknown>),
    source,
  });
  await fireTriggers(scope, null, record, deps);
  await queueAutoEnrich(scope, deps.jobs, record);
  return record.id;
}

/**
 * Applies a route (or "just save" when `route` is null): creates the record and/or queues
 * the destination send. Failures mark the item `failed` with the reason.
 */
async function applyDecision(
  scope: WorkspaceScope,
  id: string,
  route: RouteRow | null,
  deps: InboxDeps,
): Promise<InboxItem> {
  const item = await requireItem(scope, id);
  const decided = { routeId: route?.id ?? null, decidedAt: new Date(), error: null };
  let recordId: string | null = null;
  try {
    // A route with only a destination sends the URL; anything else saves a record first.
    if (!route?.destinationId || route.typeId)
      recordId = await createRecordFor(scope, item, route, deps);
    await scope.update(schema.inboxItems, id, { ...decided, recordId, status: "done" });
    if (route?.destinationId) {
      const run = await sendToDestination(
        scope,
        {
          id: route.destinationId,
          recordId,
          url: recordId ? null : (item.normalizedUrl ?? item.url),
          inboxItemId: id,
          via: { kind: "inbox", id, name: route.label },
        },
        deps,
      );
      // An inline send (no job runtime) may already have failed and flagged the item.
      await scope.update(schema.inboxItems, id, { runId: run.id });
    }
  } catch (e) {
    await scope.update(schema.inboxItems, id, {
      ...decided,
      recordId,
      status: "failed",
      error: (e as Error).message,
    });
  }
  return getInboxItem(scope, id);
}

/** One tap in triage. */
export async function decideInboxItem(
  scope: WorkspaceScope,
  id: string,
  decision: TriageDecision,
  deps: InboxDeps & { remember?: "host" | null },
): Promise<InboxItem> {
  const item = await requireItem(scope, id);
  if (item.status === "done") {
    throw new ConflictError("This item was already applied; capture it again to file it twice");
  }
  if (item.proposal) return decideProposal(scope, item, decision, deps);
  if (decision.kind === "accept") throw new ValidationError("Only agent proposals can be accepted");
  const suggestion = item.suggestion as StoredSuggestion | null;
  const logged = {
    inboxItemId: id,
    signals: item.signals,
    candidates: item.candidates,
    suggestion: suggestion
      ? {
          routeId: suggestion.routeId,
          confidence: suggestion.confidence,
          reason: suggestion.reason,
        }
      : null,
    decidedBy: "user",
    ruleId: null,
  };
  if (decision.kind === "dismiss") {
    await scope.update(schema.inboxItems, id, {
      status: "dismissed",
      decidedAt: new Date(),
      error: null,
    });
    await logDecision(scope, { ...logged, finalRouteId: null, finalKind: "dismiss" });
    return getInboxItem(scope, id);
  }
  if (decision.kind === "save") {
    await logDecision(scope, { ...logged, finalRouteId: null, finalKind: "save" });
    return applyDecision(scope, id, null, deps);
  }
  const tree = await loadRouteTree(scope);
  const route = tree.byId.get(decision.routeId);
  if (!route) throw new NotFoundError("Route not found");
  if (tree.children.get(route.id)?.length) {
    throw new ValidationError(`"${route.label}" is a group; pick one of its routes`);
  }
  await logDecision(scope, { ...logged, finalRouteId: route.id, finalKind: "route" });
  if (deps.remember === "host") {
    const host = hostOf(item.normalizedUrl ?? item.url);
    if (host) await rememberHost(scope, host, route.id, route.label);
  }
  return applyDecision(scope, id, route, deps);
}

/**
 * Agent proposals (ADR 0022): accept runs exactly what was proposed (with edited data, for
 * records); dismiss drops it. They aren't classification decisions, so nothing is logged
 * for the learning loop.
 */
function agentName(item: ItemRow): string {
  const agent = item.source.agent;
  return typeof agent === "string" ? `Agent: ${agent}` : "Agent";
}

async function decideProposal(
  scope: WorkspaceScope,
  item: ItemRow,
  decision: TriageDecision,
  deps: InboxDeps,
): Promise<InboxItem> {
  const proposal = item.proposal as Proposal;
  const decided = { decidedAt: new Date(), error: null };
  if (decision.kind === "dismiss") {
    await scope.update(schema.inboxItems, item.id, { ...decided, status: "dismissed" });
    return getInboxItem(scope, item.id);
  }
  if (decision.kind !== "accept") {
    throw new ValidationError("Accept or dismiss an agent's proposal");
  }
  try {
    if (proposal.kind === "record") {
      const record = await createRecord(scope, {
        typeId: proposal.typeId,
        data: decision.data ?? proposal.data,
        source: { kind: "agent", inboxItemId: item.id, agent: item.source.agent ?? null },
      });
      await scope.update(schema.inboxItems, item.id, {
        ...decided,
        recordId: record.id,
        status: "done",
      });
      await fireTriggers(scope, null, record, deps);
      await queueAutoEnrich(scope, deps.jobs, record);
    } else {
      await scope.update(schema.inboxItems, item.id, { ...decided, status: "done" });
      const run = await sendToDestination(
        scope,
        {
          id: proposal.destinationId,
          recordId: proposal.recordId,
          url: proposal.url,
          inboxItemId: item.id,
          via: { kind: "inbox", id: item.id, name: agentName(item) },
        },
        deps,
      );
      await scope.update(schema.inboxItems, item.id, { runId: run.id });
    }
  } catch (e) {
    await scope.update(schema.inboxItems, item.id, {
      ...decided,
      status: "failed",
      error: (e as Error).message,
    });
  }
  return getInboxItem(scope, item.id);
}

// ---------- Housekeeping ----------

const RESET: Partial<typeof schema.inboxItems.$inferInsert> = {
  status: "new",
  suggestion: null,
  candidates: [],
  routeId: null,
  recordId: null,
  runId: null,
  otherWorkspace: null,
  error: null,
  decidedAt: null,
};

/** Runs the cascade again (e.g. after adding rules). Applied items keep their record. */
export async function reprocessInboxItem(
  scope: WorkspaceScope,
  id: string,
  deps: InboxDeps,
): Promise<InboxItem> {
  const item = await requireItem(scope, id);
  if (item.status === "done") throw new ConflictError("This item was already applied");
  if (item.proposal) throw new ConflictError("Agent proposals aren't classified");
  await scope.update(schema.inboxItems, id, { ...RESET, signals: {} });
  await enqueueProcess(scope, id, deps);
  return getInboxItem(scope, id);
}

/** Moves an item to another of the owner's workspaces and processes it there. */
export async function moveInboxItem(
  db: Database,
  ownerId: string,
  scope: WorkspaceScope,
  id: string,
  targetWorkspaceId: string,
  deps: InboxDeps,
): Promise<{ scope: WorkspaceScope; item: InboxItem }> {
  const item = await requireItem(scope, id);
  if (item.status === "done") throw new ConflictError("This item was already applied");
  if (item.proposal) throw new ConflictError("Agent proposals belong to their workspace");
  if (targetWorkspaceId === scope.workspaceId) throw new ValidationError("It's already here");
  const target = await getWorkspace(db, ownerId, targetWorkspaceId);
  if (!target) throw new NotFoundError("Workspace not found");
  const targetScope = new WorkspaceScope(db, target.id);
  await scope.transaction(async (tx) => {
    await tx.delete(schema.inboxItems, id);
    await new WorkspaceScope(tx.db, target.id).insert(schema.inboxItems, {
      id,
      url: item.url,
      normalizedUrl: item.normalizedUrl,
      text: item.text,
      source: { ...item.source, movedFrom: scope.workspaceId },
      ...RESET,
      duplicateOfId:
        (await findDuplicate(new WorkspaceScope(tx.db, target.id), item.normalizedUrl, id))?.id ??
        null,
      createdAt: item.createdAt,
    });
  });
  await enqueueProcess(targetScope, id, deps);
  return { scope: targetScope, item: await getInboxItem(targetScope, id) };
}

export async function deleteInboxItem(scope: WorkspaceScope, id: string): Promise<boolean> {
  if (!(await scope.delete(schema.inboxItems, id))) throw new NotFoundError("Inbox item not found");
  return true;
}

const STATS_WINDOW_DAYS = 30;

/** Open counts, and how items were filed in the last 30 days. */
export async function inboxStats(scope: WorkspaceScope): Promise<{
  open: Record<InboxStatus, number>;
  decided: { rule: number; llm: number; user: number };
}> {
  const d = schema.decisionLog;
  const since = new Date(Date.now() - STATS_WINDOW_DAYS * 86_400_000);
  const [open, rows] = await Promise.all([
    statusCounts(scope),
    scope.db
      .select({ by: d.decidedBy, n: count() })
      .from(d)
      .where(scope.where(d, gte(d.createdAt, since), inArray(d.finalKind, ["route", "save"])))
      .groupBy(d.decidedBy),
  ]);
  const decided = { rule: 0, llm: 0, user: 0 };
  for (const r of rows) if (r.by in decided) decided[r.by as keyof typeof decided] = r.n;
  return { open, decided };
}

export async function listDecisions(
  scope: WorkspaceScope,
  query: {
    inboxItemId?: string;
    decidedBy?: "rule" | "llm" | "user";
    limit?: number;
    offset?: number;
  } = {},
): Promise<{ items: Decision[]; total: number }> {
  const d = schema.decisionLog;
  const where = and(
    query.inboxItemId ? eq(d.inboxItemId, query.inboxItemId) : undefined,
    query.decidedBy ? eq(d.decidedBy, query.decidedBy) : undefined,
  );
  const [rows, [total], tree, rules] = await Promise.all([
    scope.findMany(d, {
      where,
      orderBy: desc(d.createdAt),
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    }),
    scope.db.select({ n: count() }).from(d).where(scope.where(d, where)),
    loadRouteTree(scope),
    scope.findMany(schema.rules),
  ]);
  const itemIds = rows.flatMap((r) => (r.inboxItemId ? [r.inboxItemId] : []));
  const items = itemIds.length
    ? await scope.findMany(schema.inboxItems, { where: inArray(schema.inboxItems.id, itemIds) })
    : [];
  const label = (id: string | null | undefined) =>
    id && tree.byId.has(id) ? tree.path(id).join(" › ") : null;
  return {
    total: total?.n ?? 0,
    items: rows.map((r) => {
      const s = r.suggestion as { routeId?: string; confidence?: number; reason?: string } | null;
      const item = items.find((i) => i.id === r.inboxItemId);
      return {
        id: r.id,
        inboxItemId: r.inboxItemId,
        url: item?.normalizedUrl ?? item?.url ?? null,
        signals: r.signals,
        candidates: r.candidates.map((id) => ({ id, label: label(id) ?? "(deleted route)" })),
        suggestion: s
          ? {
              routeId: s.routeId ?? null,
              routeLabel: label(s.routeId),
              confidence: s.confidence ?? null,
              reason: s.reason ?? null,
            }
          : null,
        model: r.model,
        decidedBy: r.decidedBy as Decision["decidedBy"],
        ruleId: r.ruleId,
        ruleName: rules.find((x) => x.id === r.ruleId)?.name ?? null,
        finalRouteId: r.finalRouteId,
        finalLabel:
          r.finalKind === "save"
            ? "Just save"
            : r.finalKind === "dismiss"
              ? "Dismissed"
              : r.finalKind === "triage"
                ? "Sent to triage"
                : (label(r.finalRouteId) ?? "(deleted route)"),
        createdAt: r.createdAt.toISOString(),
      };
    }),
  };
}

/** The rule test panel's context for an item, or for a bare URL (normalized, no network). */
export async function ruleContextFor(
  scope: WorkspaceScope,
  input: { inboxItemId?: string | null; url?: string | null },
) {
  if (input.inboxItemId) {
    const item = await requireItem(scope, input.inboxItemId);
    return ruleContext({
      url: item.normalizedUrl ?? item.url,
      text: item.text,
      source: item.source,
      signals: item.signals,
    });
  }
  const raw = extractUrl(input.url ?? null) ?? input.url ?? null;
  return ruleContext({
    url: raw ? (normalizeCapturedUrl(raw) ?? raw) : null,
    text: null,
    source: { kind: "test" },
    signals: {},
  });
}

export function inboxProcessJob(
  scopeFor: (workspaceId: string) => WorkspaceScope,
  deps: Omit<InboxDeps, "jobs"> & { jobs?: InboxDeps["jobs"] },
) {
  return defineJob<{ workspaceId: string; itemId: string }, { status: string | null }>({
    name: INBOX_PROCESS_JOB,
    retryLimit: 1,
    handler: async (job) => {
      const item = await processInboxItem(scopeFor(job.data.workspaceId), job.data.itemId, deps);
      return { status: item?.status ?? null };
    },
  });
}
