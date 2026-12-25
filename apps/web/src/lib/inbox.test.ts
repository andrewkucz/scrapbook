import type { Route } from "@scrapbook/contract";
import { describe, expect, it } from "vite-plus/test";

import {
  CONDITION_HELPERS,
  addClause,
  buildRouteTree,
  captureInput,
  flattenRouteTree,
  formatAge,
  helperValueFrom,
  inboxListInput,
  isKeyboardShortcut,
  leafRoutes,
  orderCandidates,
  parseDecisionsSearch,
  parseExamples,
  parseInboxSearch,
  parseThreshold,
  pollWhileNew,
  routeSubtreeIds,
  ruleOutcomeLabel,
  sourceLabel,
  tabCount,
  tabIncludes,
} from "./inbox";

let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

function route(label: string, parent?: Route, extra: Partial<Route> = {}): Route {
  return {
    id: id(),
    key: label.toLowerCase(),
    label,
    description: null,
    examples: [],
    parentId: parent?.id ?? null,
    path: [...(parent?.path ?? []), label],
    isGroup: false,
    typeId: null,
    typeName: null,
    destinationId: null,
    destinationName: null,
    recordMap: null,
    autoApplyThreshold: null,
    position: 0,
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

// A: leaf; G: group with leaves Y (position 1) and X (position 0).
const a = route("A", undefined, { position: 1 });
const g = route("G", undefined, { position: 0, isGroup: true });
const y = route("Y", g, { position: 1 });
const x = route("X", g, { position: 0 });
const routes = [a, y, g, x];

describe("inbox search", () => {
  it("keeps the default tab out of the URL and drops junk", () => {
    expect(parseInboxSearch({ status: "open", page: "2", q: " " })).toEqual({
      status: undefined,
      q: undefined,
      page: 2,
    });
    expect(parseInboxSearch({ status: "triage", q: "abc", page: "-1" })).toEqual({
      status: "triage",
      q: "abc",
      page: undefined,
    });
    expect(parseInboxSearch({ status: "bogus" }).status).toBeUndefined();
  });

  it("maps to the list input", () => {
    expect(inboxListInput({})).toEqual({
      status: "open",
      search: undefined,
      limit: 50,
      offset: 0,
    });
    expect(inboxListInput({ status: "done", q: " x ", page: 2 })).toMatchObject({
      status: "done",
      search: "x",
      offset: 100,
    });
  });

  it("counts tabs", () => {
    const counts = { new: 1, triage: 2, failed: 3, done: 4, dismissed: 5 };
    expect(tabCount(counts, "open")).toBe(6);
    expect(tabCount(counts, "all")).toBe(15);
    expect(tabCount(counts, "failed")).toBe(3);
    expect(tabCount({ triage: 1 }, "open")).toBe(1);
    expect(tabCount(undefined, "open")).toBe(0);
  });

  it("knows which statuses a tab shows", () => {
    expect(tabIncludes("open", "new")).toBe(true);
    expect(tabIncludes("open", "done")).toBe(false);
    expect(tabIncludes("all", "dismissed")).toBe(true);
    expect(tabIncludes("triage", "failed")).toBe(false);
  });

  it("polls only while an item is new", () => {
    expect(pollWhileNew([{ status: "triage" }, { status: "new" }])).toBe(1500);
    expect(pollWhileNew([{ status: "done" }])).toBe(false);
    expect(pollWhileNew(undefined)).toBe(false);
  });
});

describe("captureInput", () => {
  it("sends a lone URL as url, anything else as text", () => {
    expect(captureInput("  https://example.com/a?b=1 ")).toEqual({
      url: "https://example.com/a?b=1",
    });
    expect(captureInput("look https://example.com/a")).toEqual({
      text: "look https://example.com/a",
    });
    expect(captureInput("example.com")).toEqual({ text: "example.com" });
    expect(captureInput("https://")).toEqual({ text: "https://" });
    expect(captureInput("   ")).toBeNull();
  });
});

describe("formatting", () => {
  const now = Date.parse("2026-06-01T12:00:00Z");
  it("formats ages", () => {
    expect(formatAge("2026-06-01T11:59:50Z", now)).toBe("just now");
    expect(formatAge("2026-06-01T11:55:00Z", now)).toBe("5 min");
    expect(formatAge("2026-06-01T09:00:00Z", now)).toBe("3 h");
    expect(formatAge("2026-05-30T12:00:00Z", now)).toBe("2 d");
    // Clock skew never shows a negative age.
    expect(formatAge("2026-06-01T12:01:00Z", now)).toBe("just now");
  });

  it("labels sources", () => {
    expect(sourceLabel({ kind: "share", app: "Safari" })).toBe("share · Safari");
    expect(sourceLabel({ kind: "web" })).toBe("web");
    expect(sourceLabel({})).toBe("api");
  });
});

describe("route tree", () => {
  it("nests by parent and orders siblings by position", () => {
    const flat = flattenRouteTree(buildRouteTree(routes));
    expect(flat.map((f) => [f.route.label, f.depth])).toEqual([
      ["G", 0],
      ["X", 1],
      ["Y", 1],
      ["A", 0],
    ]);
  });

  it("treats routes with a missing parent as roots", () => {
    const orphan = route("O", undefined, { parentId: id(), position: 5 });
    expect(buildRouteTree([...routes, orphan]).map((nd) => nd.route.label)).toEqual([
      "G",
      "A",
      "O",
    ]);
  });

  it("lists leaves in tree order", () => {
    expect(leafRoutes(routes).map((r) => r.label)).toEqual(["X", "Y", "A"]);
  });

  it("finds a route's subtree", () => {
    expect(routeSubtreeIds(routes, g.id)).toEqual(new Set([g.id, x.id, y.id]));
    expect(routeSubtreeIds(routes, a.id)).toEqual(new Set([a.id]));
  });

  it("orders candidates with the suggestion first", () => {
    expect(
      orderCandidates([a.id, y.id, x.id], { routeId: y.id }, routes).map((r) => r.label),
    ).toEqual(["Y", "X", "A"]);
    // A suggestion outside the candidates still shows; unknown ids are dropped.
    expect(orderCandidates([a.id, id()], { routeId: x.id }, routes).map((r) => r.label)).toEqual([
      "X",
      "A",
    ]);
    expect(orderCandidates([], null, routes)).toEqual([]);
  });
});

describe("route fields", () => {
  it("parses examples and thresholds", () => {
    expect(parseExamples(" a \n\n b\n")).toEqual(["a", "b"]);
    expect(parseThreshold("")).toBeNull();
    expect(parseThreshold("0.75")).toBe(0.75);
    expect(parseThreshold("1.5")).toBeUndefined();
    expect(parseThreshold("x")).toBeUndefined();
  });
});

describe("rules", () => {
  const byId = new Map(routes.map((r) => [r.id, r]));

  it("labels outcomes", () => {
    expect(ruleOutcomeLabel({ kind: "route", routeId: x.id }, byId)).toBe("G › X");
    expect(ruleOutcomeLabel({ kind: "narrow", routeIds: [a.id, g.id] }, byId)).toBe(
      "narrow to A, G",
    );
    expect(ruleOutcomeLabel({ kind: "route", routeId: id() }, byId)).toBe("(deleted category)");
  });

  const helper = (hid: string) => CONDITION_HELPERS.find((h) => h.id === hid)!;

  it("builds condition snippets", () => {
    expect(helper("host").build("example.com")).toBe('host = "example.com"');
    expect(helper("hostSuffix").build("example.com")).toBe(
      "$contains(host, /(^|\\.)example\\.com$/)",
    );
    expect(helper("pathPrefix").build("/title")).toBe('$substring(path, 0, 6) = "/title"');
    expect(helper("jsonLd").build("Product")).toBe('"Product" in signals.jsonLdTypes');
    expect(helper("ogType").build('a"b')).toBe('signals.ogType = "a\\"b"');
  });

  it("joins clauses with and", () => {
    expect(addClause("", "a = 1")).toBe("a = 1");
    expect(addClause("a = 1", "b = 2")).toBe("a = 1 and b = 2");
    expect(addClause("a = 1 or b = 2", "c = 3")).toBe("(a = 1 or b = 2) and c = 3");
  });

  it("pre-fills helper values from a tested context", () => {
    const ctx = {
      host: "www.example.com",
      path: "/title/tt1/",
      signals: { jsonLdTypes: ["Product", "Thing"], ogType: "website" },
    };
    expect(helperValueFrom(helper("host"), ctx)).toBe("example.com");
    expect(helperValueFrom(helper("pathPrefix"), ctx)).toBe("/title");
    expect(helperValueFrom(helper("jsonLd"), ctx)).toBe("Product");
    expect(helperValueFrom(helper("ogType"), ctx)).toBe("website");
    expect(helperValueFrom(helper("ogType"), null)).toBe("");
  });
});

describe("decisions search", () => {
  it("parses the filter", () => {
    expect(parseDecisionsSearch({ decidedBy: "llm", page: "1" })).toEqual({
      decidedBy: "llm",
      page: 1,
    });
    expect(parseDecisionsSearch({ decidedBy: "robot" })).toEqual({
      decidedBy: undefined,
      page: undefined,
    });
  });
});

describe("isKeyboardShortcut", () => {
  const key = (
    target: unknown,
    mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey", boolean>> = {},
  ) => ({
    key: "j",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    ...mods,
    target: target as EventTarget | null,
  });
  const el = (tagName: string, inside: string | null = null) => ({
    tagName,
    closest: (selector: string) => (inside && selector.includes(inside) ? {} : null),
  });

  it("ignores typing, modifiers, menus and dialogs", () => {
    expect(isKeyboardShortcut(key(el("BODY")))).toBe(true);
    expect(isKeyboardShortcut(key(null))).toBe(true);
    expect(isKeyboardShortcut(key(el("INPUT")))).toBe(false);
    expect(isKeyboardShortcut(key(el("TEXTAREA")))).toBe(false);
    expect(isKeyboardShortcut(key(el("BODY"), { metaKey: true }))).toBe(false);
    expect(isKeyboardShortcut(key(el("DIV", 'role="menu"')))).toBe(false);
    expect(isKeyboardShortcut(key(el("BUTTON", 'role="dialog"')))).toBe(false);
  });
});
