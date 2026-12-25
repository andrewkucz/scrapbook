/**
 * Pure helpers for the learning loop: rule suggestions, sightings ("where have I seen this
 * URL?") and classifier evals.
 */
import type {
  ClassifierEval,
  InboxStatus,
  Route,
  RuleSuggestion,
  Sighting,
} from "@scrapbook/contract";

import { routePathLabel } from "./inbox";

// ---------- Rule suggestions ----------

/** "5 of 5 items". */
export function suggestionAgreement(s: Pick<RuleSuggestion, "count" | "total">): string {
  return `${s.count} of ${s.total} ${s.total === 1 ? "item" : "items"}`;
}

/** "1 suggested rule", "2 suggested rules". */
export function suggestedRulesLabel(n: number): string {
  return `${n} suggested ${n === 1 ? "rule" : "rules"}`;
}

// ---------- Sightings ----------

/**
 * Whether a card fetches its sightings: only once processing is over, and only on the item
 * page (`always`). List cards skip them so a page of cards isn't one request per card; the
 * "Captured before" notice already covers duplicates there.
 */
export function wantsSightings(status: InboxStatus, always: boolean): boolean {
  return status !== "new" && always;
}

export type SightingLink =
  | { to: "/inbox/$itemId"; params: { itemId: string } }
  | { to: "/records/$recordId"; params: { recordId: string } }
  | { to: "/runs/$runId"; params: { runId: string } };

/** Where a sighting links to; null in another workspace (the app only shows the current one). */
export function sightingLink(s: Sighting, currentWorkspaceId: string | null): SightingLink | null {
  if (s.workspaceId !== currentWorkspaceId) return null;
  switch (s.kind) {
    case "inbox":
      return { to: "/inbox/$itemId", params: { itemId: s.id } };
    case "record":
      return { to: "/records/$recordId", params: { recordId: s.id } };
    case "run":
      return { to: "/runs/$runId", params: { runId: s.id } };
  }
}

export const SIGHTING_KIND_LABEL: Record<Sighting["kind"], string> = {
  inbox: "Inbox item",
  record: "Record",
  run: "Sent",
};

// ---------- Evals ----------

export type EvalStatus = ClassifierEval["status"];

/** How often an eval page or list polls while an eval is queued or running. */
export const EVAL_POLL_MS = 2000;

export const EVAL_LIMIT_DEFAULT = 50;
export const EVAL_LIMIT_MAX = 500;

export function isEvalActive(status: EvalStatus): boolean {
  return status === "queued" || status === "running";
}

/** `refetchInterval` for eval queries: poll while any shown eval is still going. */
export function pollWhileEvalActive(evals: { status: EvalStatus }[] | undefined): number | false {
  return evals?.some((e) => isEvalActive(e.status)) ? EVAL_POLL_MS : false;
}

/** The limit field: a whole number from 1 to 500, else undefined. */
export function parseEvalLimit(text: string): number | undefined {
  if (!/^\s*\d+\s*$/.test(text)) return undefined;
  const n = Number(text);
  return n >= 1 && n <= EVAL_LIMIT_MAX ? n : undefined;
}

export type Ratio = { num: number; den: number };

/** "80%", or "—" with nothing to divide by. */
export function formatRatio({ num, den }: Ratio): string {
  if (den <= 0) return "—";
  return `${Math.round((num / den) * 100)}%`;
}

/** "4/5". */
export function formatFraction({ num, den }: Ratio): string {
  return `${num}/${den}`;
}

export type EvalMetrics = {
  /** Cases replayed so far, of all. */
  progress: Ratio;
  /** Predicted the route you chose. */
  accuracy: Ratio;
  /** Of the cases that would have been auto-applied, how many were right. */
  precision: Ratio;
  /** How many cases would have been auto-applied at the threshold. */
  coverage: Ratio;
};

export function evalMetrics(
  e: Pick<ClassifierEval, "total" | "done" | "correct" | "confident" | "confidentCorrect">,
): EvalMetrics {
  return {
    progress: { num: e.done, den: e.total },
    accuracy: { num: e.correct, den: e.done },
    precision: { num: e.confidentCorrect, den: e.confident },
    coverage: { num: e.confident, den: e.done },
  };
}

/** A route's label for eval tables: "Group › Route", "—" when none, or "(deleted category)". */
export function evalRouteLabel(id: string | null, routeById: Map<string, Route>): string {
  if (!id) return "—";
  const r = routeById.get(id);
  return r ? routePathLabel(r) : "(deleted category)";
}

/** Per-route rows, the most-used routes first. */
export function sortPerRoute<T extends { total: number; path: string[] }>(rows: T[]): T[] {
  return [...rows].sort(
    (a, b) => b.total - a.total || a.path.join(" › ").localeCompare(b.path.join(" › ")),
  );
}
