import type { Route, Sighting } from "@scrapbook/contract";
import { describe, expect, it } from "vite-plus/test";

import {
  evalMetrics,
  evalRouteLabel,
  formatFraction,
  formatRatio,
  isEvalActive,
  parseEvalLimit,
  pollWhileEvalActive,
  sightingLink,
  sortPerRoute,
  suggestedRulesLabel,
  suggestionAgreement,
  wantsSightings,
} from "./learning";

const WS = "00000000-0000-4000-8000-000000000001";
const OTHER_WS = "00000000-0000-4000-8000-000000000002";
const ID = "00000000-0000-4000-8000-0000000000aa";

describe("rule suggestions", () => {
  it("says how many items agreed", () => {
    expect(suggestionAgreement({ count: 5, total: 5 })).toBe("5 of 5 items");
    expect(suggestionAgreement({ count: 4, total: 5 })).toBe("4 of 5 items");
    expect(suggestionAgreement({ count: 1, total: 1 })).toBe("1 of 1 item");
  });

  it("counts suggestions for the banner", () => {
    expect(suggestedRulesLabel(1)).toBe("1 suggested rule");
    expect(suggestedRulesLabel(2)).toBe("2 suggested rules");
  });
});

describe("sightings", () => {
  it("fetches only once processing is over, and in lists only while waiting on a person", () => {
    expect(wantsSightings("new", false)).toBe(false);
    expect(wantsSightings("new", true)).toBe(false);
    expect(wantsSightings("triage", false)).toBe(false);
    expect(wantsSightings("failed", false)).toBe(false);
    expect(wantsSightings("triage", true)).toBe(true);
    expect(wantsSightings("done", false)).toBe(false);
    expect(wantsSightings("dismissed", false)).toBe(false);
    expect(wantsSightings("done", true)).toBe(true);
  });

  const sighting = (kind: Sighting["kind"], workspaceId = WS): Sighting => ({
    kind,
    id: ID,
    workspaceId,
    workspaceName: "W",
    title: null,
    status: null,
    at: "2026-12-01T00:00:00.000Z",
  });

  it("links to the item, record or run in the current workspace", () => {
    expect(sightingLink(sighting("inbox"), WS)).toEqual({
      to: "/inbox/$itemId",
      params: { itemId: ID },
    });
    expect(sightingLink(sighting("record"), WS)).toEqual({
      to: "/records/$recordId",
      params: { recordId: ID },
    });
    expect(sightingLink(sighting("run"), WS)).toEqual({
      to: "/runs/$runId",
      params: { runId: ID },
    });
  });

  it("doesn't link into other workspaces", () => {
    expect(sightingLink(sighting("record", OTHER_WS), WS)).toBeNull();
    expect(sightingLink(sighting("inbox"), null)).toBeNull();
  });
});

describe("evals", () => {
  it("polls only while queued or running", () => {
    expect(isEvalActive("queued")).toBe(true);
    expect(isEvalActive("running")).toBe(true);
    expect(isEvalActive("done")).toBe(false);
    expect(isEvalActive("failed")).toBe(false);
    expect(pollWhileEvalActive(undefined)).toBe(false);
    expect(pollWhileEvalActive([{ status: "done" }, { status: "failed" }])).toBe(false);
    expect(pollWhileEvalActive([{ status: "done" }, { status: "running" }])).toBe(2000);
  });

  it("parses the case limit", () => {
    expect(parseEvalLimit("50")).toBe(50);
    expect(parseEvalLimit(" 1 ")).toBe(1);
    expect(parseEvalLimit("500")).toBe(500);
    expect(parseEvalLimit("501")).toBeUndefined();
    expect(parseEvalLimit("0")).toBeUndefined();
    expect(parseEvalLimit("")).toBeUndefined();
    expect(parseEvalLimit("2.5")).toBeUndefined();
    expect(parseEvalLimit("-3")).toBeUndefined();
    expect(parseEvalLimit("1e2")).toBeUndefined();
  });

  it("formats ratios, with a dash when there's nothing to divide by", () => {
    expect(formatRatio({ num: 4, den: 5 })).toBe("80%");
    expect(formatRatio({ num: 2, den: 3 })).toBe("67%");
    expect(formatRatio({ num: 0, den: 0 })).toBe("—");
    expect(formatFraction({ num: 4, den: 5 })).toBe("4/5");
  });

  it("derives accuracy, auto-apply precision and coverage", () => {
    const m = evalMetrics({ total: 10, done: 8, correct: 6, confident: 5, confidentCorrect: 4 });
    expect(m.progress).toEqual({ num: 8, den: 10 });
    expect(m.accuracy).toEqual({ num: 6, den: 8 });
    expect(m.precision).toEqual({ num: 4, den: 5 });
    expect(m.coverage).toEqual({ num: 5, den: 8 });
    expect(formatRatio(m.accuracy)).toBe("75%");
    expect(formatRatio(m.coverage)).toBe("63%");
  });

  it("labels routes, missing predictions and deleted routes", () => {
    const route = { id: ID, label: "Leaf", path: ["Group", "Leaf"] } as Route;
    const byId = new Map([[ID, route]]);
    expect(evalRouteLabel(ID, byId)).toBe("Group › Leaf");
    expect(evalRouteLabel(null, byId)).toBe("—");
    expect(evalRouteLabel(WS, byId)).toBe("(deleted category)");
  });

  it("sorts per-route rows by cases, then path", () => {
    const rows = [
      { total: 1, path: ["B"] },
      { total: 3, path: ["C"] },
      { total: 1, path: ["A"] },
    ];
    expect(sortPerRoute(rows).map((r) => r.path[0])).toEqual(["C", "A", "B"]);
  });
});
