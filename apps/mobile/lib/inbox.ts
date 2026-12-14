import type { InboxItem, InboxStatus, Route } from "@scrapbook/contract";

export const INBOX_POLL_MS = 2000;

export const INBOX_STATUS_LABEL: Record<InboxStatus, string> = {
  new: "Processing…",
  triage: "Needs a decision",
  done: "Done",
  failed: "Failed",
  dismissed: "Dismissed",
};

export const INBOX_STATUS_COLOR: Record<InboxStatus, string> = {
  new: "gray",
  triage: "blue",
  done: "green",
  failed: "red",
  dismissed: "gray",
};

/** Run statuses that are still moving (see `runStatusSchema`). */
const ACTIVE_RUN = new Set(["queued", "running", "retrying"]);

/** Whether the item will change without anyone acting on it, so the screen should poll. */
export function inboxItemBusy(item: InboxItem): boolean {
  return item.status === "new" || (item.runStatus != null && ACTIVE_RUN.has(item.runStatus));
}

/** "Group › Route". */
export function routePath(route: Route): string {
  return route.path.length ? route.path.join(" › ") : route.label;
}

export function inboxTitle(item: InboxItem): string {
  return item.title ?? item.host ?? item.url ?? item.text ?? "Untitled";
}

export function percent(confidence: number): string {
  return `${Math.round(confidence * 100)}%`;
}

/** "Suggested: Group › Route (82%)" for a list row, or null. */
export function suggestionLine(item: InboxItem, routes: Map<string, Route>): string | null {
  const s = item.suggestion;
  if (!s) return null;
  const route = routes.get(s.routeId);
  if (!route) return null;
  const verb = s.needsApproval ? "Approve" : "Suggested";
  return `${verb}: ${routePath(route)} (${percent(s.confidence)})`;
}

/** The agent's name for items an agent proposed (ADR 0022), else null. */
export function agentName(item: Pick<InboxItem, "source">): string | null {
  if (item.source.kind !== "agent") return null;
  return typeof item.source.agent === "string" && item.source.agent ? item.source.agent : "agent";
}

/** "Proposes a new Thing" / "Proposes a send to Somewhere", for a list row. */
export function proposalLine(item: InboxItem): string | null {
  const p = item.proposal;
  if (!p) return null;
  return p.kind === "record"
    ? `Proposes a new ${p.typeName ?? "record"}`
    : `Proposes a send to ${p.destinationName ?? "a destination"}`;
}
