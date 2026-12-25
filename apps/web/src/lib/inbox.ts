/** Pure helpers for the inbox, routes, rules and decision log pages (ADR 0005, 0010). */
import type { InboxItem, InboxStatus, Route, RuleOutcome, Suggestion } from "@scrapbook/contract";

import { parsePage } from "./records-search";

// ---------- Inbox list ----------

export type InboxTab = "open" | "triage" | "failed" | "done" | "dismissed" | "all";

export const INBOX_TABS: { value: InboxTab; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "triage", label: "Triage" },
  { value: "failed", label: "Failed" },
  { value: "done", label: "Done" },
  { value: "dismissed", label: "Dismissed" },
  { value: "all", label: "All" },
];

/** Statuses that count as open: still waiting for something or someone. */
export const OPEN_STATUSES: InboxStatus[] = ["new", "triage", "failed"];

export const INBOX_PAGE_SIZE = 50;

/** How often the inbox polls while a shown item is still being processed. */
export const INBOX_POLL_MS = 1500;

export type InboxSearch = { status?: InboxTab; q?: string; page?: number };

export function parseInboxTab(value: unknown): InboxTab | undefined {
  return INBOX_TABS.find((t) => t.value === value)?.value;
}

/** "Open" is the default tab, so it stays out of the URL. */
export function parseInboxSearch(s: Record<string, unknown>): InboxSearch {
  const status = parseInboxTab(s.status);
  return {
    status: status === "open" ? undefined : status,
    q: typeof s.q === "string" && s.q.trim() ? s.q : undefined,
    page: parsePage(s.page),
  };
}

export function inboxListInput(s: InboxSearch) {
  return {
    status: s.status ?? "open",
    search: s.q?.trim() || undefined,
    limit: INBOX_PAGE_SIZE,
    offset: (s.page ?? 0) * INBOX_PAGE_SIZE,
  } as const;
}

/** The number shown on a tab, from `inbox.list`'s per-status counts. */
export function tabCount(
  counts: Partial<Record<InboxStatus, number>> | undefined,
  tab: InboxTab,
): number {
  if (!counts) return 0;
  const sum = (statuses: readonly InboxStatus[]) =>
    statuses.reduce((n, s) => n + (counts[s] ?? 0), 0);
  if (tab === "open") return sum(OPEN_STATUSES);
  if (tab === "all") return sum(["new", "triage", "failed", "done", "dismissed"]);
  return counts[tab] ?? 0;
}

/** Whether an item with this status belongs on the tab. */
export function tabIncludes(tab: InboxTab, status: InboxStatus): boolean {
  if (tab === "all") return true;
  if (tab === "open") return OPEN_STATUSES.includes(status);
  return tab === status;
}

/** `refetchInterval` for inbox queries: poll while any shown item is still `new`. */
export function pollWhileNew(items: { status: InboxStatus }[] | undefined): number | false {
  return items?.some((i) => i.status === "new") ? INBOX_POLL_MS : false;
}

/** Items still waiting on a person: decide them with one tap. */
export function canDecide(status: InboxStatus): boolean {
  return status === "triage" || status === "failed";
}

/**
 * What to send to `inbox.capture` for pasted or typed input: a lone http(s) URL as `url`,
 * anything else as `text` (the server finds a URL in it). Null when there's nothing to send.
 */
export function captureInput(raw: string): { url: string } | { text: string } | null {
  const value = raw.trim();
  if (!value) return null;
  if (!/\s/.test(value) && /^https?:\/\//i.test(value)) {
    try {
      new URL(value);
      return { url: value };
    } catch {
      // Not a URL after all; capture it as text.
    }
  }
  return { text: value };
}

/** Whether a keyboard or paste event happened while typing somewhere. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object" || !("tagName" in target)) return false;
  const el = target as { tagName: string; isContentEditable?: boolean };
  return (
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT" ||
    !!el.isContentEditable
  );
}

/**
 * A plain key press meant for the page: no modifiers, not typed into a field, and not inside an
 * open menu or dialog.
 */
export function isKeyboardShortcut(e: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  target: EventTarget | null;
}): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return false;
  const el = e.target as { closest?: (selector: string) => unknown } | null;
  return !el?.closest?.('[role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"]');
}

// ---------- Formatting ----------

/** "just now", "5 min", "3 h", "2 d", then the date. */
export function formatAge(iso: string, now: number = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} d`;
  return new Date(iso).toLocaleDateString();
}

/** "82%". */
export function formatConfidence(c: number | null | undefined): string {
  if (c === null || c === undefined) return "—";
  return `${Math.round(c * 100)}%`;
}

/** "share · Safari", "web", "api". */
export function sourceLabel(source: Record<string, unknown>): string {
  const kind = typeof source.kind === "string" ? source.kind : "api";
  const app = typeof source.app === "string" ? source.app : null;
  return app ? `${kind} · ${app}` : kind;
}

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

// ---------- Routes ----------

/** "Group › Route". */
export function routePathLabel(route: Pick<Route, "path" | "label">): string {
  return route.path.length > 0 ? route.path.join(" › ") : route.label;
}

export type RouteNode = { route: Route; depth: number; children: RouteNode[] };

const byPosition = (a: Route, b: Route) =>
  a.position - b.position || a.label.localeCompare(b.label);

/** Routes as a tree by `parentId`, siblings by `position` then label. Orphans become roots. */
export function buildRouteTree(routes: Route[]): RouteNode[] {
  const ids = new Set(routes.map((r) => r.id));
  const childrenOf = new Map<string | null, Route[]>();
  for (const r of routes) {
    const parent = r.parentId && ids.has(r.parentId) ? r.parentId : null;
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), r]);
  }
  const seen = new Set<string>();
  const build = (parent: string | null, depth: number): RouteNode[] =>
    [...(childrenOf.get(parent) ?? [])]
      .sort(byPosition)
      .filter((r) => !seen.has(r.id) && seen.add(r.id))
      .map((route) => ({ route, depth, children: build(route.id, depth + 1) }));
  return build(null, 0);
}

/** The tree in display order (depth-first), for indented lists. */
export function flattenRouteTree(nodes: RouteNode[]): { route: Route; depth: number }[] {
  return nodes.flatMap((n) => [
    { route: n.route, depth: n.depth },
    ...flattenRouteTree(n.children),
  ]);
}

/** Leaf routes (the ones the classifier can end on), in tree order. */
export function leafRoutes(routes: Route[]): Route[] {
  return flattenRouteTree(buildRouteTree(routes))
    .map((n) => n.route)
    .filter((r) => !r.isGroup);
}

/** A route and everything under it: none of them can become its parent. */
export function routeSubtreeIds(routes: Route[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of routes) {
      if (r.parentId && out.has(r.parentId) && !out.has(r.id)) {
        out.add(r.id);
        grew = true;
      }
    }
  }
  return out;
}

/**
 * Candidate routes for the triage buttons: the suggestion first (so it's key 1), then the
 * others in tree order. Unknown ids (e.g. a route deleted since) are dropped.
 */
export function orderCandidates(
  candidateIds: string[],
  suggestion: Pick<Suggestion, "routeId"> | null,
  routes: Route[],
): Route[] {
  const wanted = new Set(candidateIds);
  if (suggestion) wanted.add(suggestion.routeId);
  const ordered = leafRoutes(routes).filter((r) => wanted.has(r.id));
  const i = suggestion ? ordered.findIndex((r) => r.id === suggestion.routeId) : -1;
  if (i > 0) ordered.unshift(...ordered.splice(i, 1));
  return ordered;
}

/** One example per line; blank lines dropped. */
export function parseExamples(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

/** A 0..1 threshold from a text field; empty means "not set". Undefined when invalid. */
export function parseThreshold(text: string): number | null | undefined {
  if (!text.trim()) return null;
  const n = Number(text);
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : undefined;
}

// ---------- Rules ----------

/** "Group › Route", or "narrow to A, Group". */
export function ruleOutcomeLabel(outcome: RuleOutcome, routeById: Map<string, Route>): string {
  const label = (id: string) => {
    const r = routeById.get(id);
    return r ? routePathLabel(r) : "(deleted category)";
  };
  return outcome.kind === "route"
    ? label(outcome.routeId)
    : `narrow to ${outcome.routeIds.map(label).join(", ")}`;
}

export type ConditionHelper = {
  id: string;
  label: string;
  placeholder: string;
  /** Which part of a tested context pre-fills the value, if any. */
  from?: "host" | "path" | "jsonLdType" | "ogType";
  build: (value: string) => string;
};

/** A JSONata string literal. */
const str = (v: string) => JSON.stringify(v);

/** Escapes a value for a JSONata regex literal (`/…/`). */
const regexLiteral = (v: string) => v.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

export const CONDITION_HELPERS: ConditionHelper[] = [
  {
    id: "host",
    label: "host is",
    placeholder: "example.com",
    from: "host",
    build: (v) => `host = ${str(v)}`,
  },
  {
    id: "hostSuffix",
    label: "host ends with",
    placeholder: "example.com",
    from: "host",
    // The domain or any subdomain of it, not e.g. "notexample.com".
    build: (v) => `$contains(host, /(^|\\.)${regexLiteral(v.replace(/^\./, ""))}$/)`,
  },
  {
    id: "pathPrefix",
    label: "path starts with",
    placeholder: "/title",
    from: "path",
    build: (v) => `$substring(path, 0, ${v.length}) = ${str(v)}`,
  },
  {
    id: "jsonLd",
    label: "JSON-LD type is",
    placeholder: "Product",
    from: "jsonLdType",
    build: (v) => `${str(v)} in signals.jsonLdTypes`,
  },
  {
    id: "ogType",
    label: "og:type is",
    placeholder: "video.other",
    from: "ogType",
    build: (v) => `signals.ogType = ${str(v)}`,
  },
];

/** Adds a clause to a condition, joined with `and`. */
export function addClause(condition: string, clause: string): string {
  const current = condition.trim();
  if (!current) return clause;
  const wrapped = /\s(or)\s/.test(current) ? `(${current})` : current;
  return `${wrapped} and ${clause}`;
}

/** A helper's suggested value from a tested rule context. */
export function helperValueFrom(
  helper: ConditionHelper,
  context: { host: string | null; path: string | null; signals: Record<string, unknown> } | null,
): string {
  if (!context || !helper.from) return "";
  switch (helper.from) {
    case "host":
      return context.host?.replace(/^www\./, "") ?? "";
    case "path":
      // The first segment, e.g. "/title" of "/title/tt123/".
      return context.path?.match(/^\/[^/]*/)?.[0] ?? "";
    case "jsonLdType": {
      const types = context.signals.jsonLdTypes;
      return Array.isArray(types) && typeof types[0] === "string" ? types[0] : "";
    }
    case "ogType":
      return typeof context.signals.ogType === "string" ? context.signals.ogType : "";
  }
}

// ---------- Decision log ----------

export type DecidedBy = "rule" | "llm" | "user";
export const DECIDED_BY: DecidedBy[] = ["rule", "llm", "user"];

export type DecisionsSearch = { decidedBy?: DecidedBy; page?: number };

export const DECISIONS_PAGE_SIZE = 50;

export function parseDecisionsSearch(s: Record<string, unknown>): DecisionsSearch {
  return {
    decidedBy: DECIDED_BY.find((d) => d === s.decidedBy),
    page: parsePage(s.page),
  };
}

export function decisionsListInput(s: DecisionsSearch) {
  return {
    decidedBy: s.decidedBy,
    limit: DECISIONS_PAGE_SIZE,
    offset: (s.page ?? 0) * DECISIONS_PAGE_SIZE,
  };
}

/** The item's display title: signals title, else the URL, else its text. */
export function itemTitle(item: Pick<InboxItem, "title" | "url" | "text">): string {
  return item.title ?? item.url ?? (item.text ? truncate(item.text, 120) : "Untitled");
}
