import type { MapEdge, MapNode, WorkspaceMap } from "@scrapbook/contract";
import { describe, expect, it } from "vite-plus/test";

import {
  NODE_WIDTH,
  configLink,
  connectIntent,
  describeEdge,
  disconnectIntent,
  isEmptyMap,
  isOnDemandEdge,
  laneX,
  layoutMap,
  neighborhood,
  placeholders,
  suggestCondition,
} from "./model";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function n(id: string, kind: MapNode["kind"], lane: MapNode["lane"], extra: Partial<MapNode> = {}) {
  return {
    id,
    kind,
    lane,
    entityId: null,
    label: id,
    detail: null,
    icon: null,
    parentId: null,
    isGroup: false,
    enabled: true,
    health: null,
    problem: null,
    facts: [],
    lastActivityAt: null,
    ...extra,
  } satisfies MapNode;
}

function e(kind: MapEdge["kind"], source: string, target: string, narrow = false): MapEdge {
  return { id: `${kind}:${source}->${target}`, kind, source, target, narrow, label: null };
}

const FIXED = [
  n("capture", "capture", "in"),
  n("email", "email", "in"),
  n("agents", "agents", "in"),
  n("inbox", "inbox", "sort"),
  n("dashboard", "dashboard", "out"),
];

/** Two types: routes and a trigger point at the second, so it should sort level with them. */
function sample(): WorkspaceMap {
  return {
    ai: true,
    nodes: [
      ...FIXED,
      n("rule:a", "rule", "sort", { entityId: U(1) }),
      n("rule:b", "rule", "sort", { entityId: U(2) }),
      n("route:g", "route", "route", { entityId: U(3), isGroup: true }),
      n("route:x", "route", "route", { entityId: U(4), parentId: "route:g" }),
      n("route:y", "route", "route", { entityId: U(5), parentId: "route:g" }),
      n("type:1", "type", "store", { entityId: U(6), label: "First" }),
      n("type:2", "type", "store", { entityId: U(7), label: "Second" }),
      n("enricher:1", "enricher", "store", { entityId: U(8), parentId: "type:2" }),
      n("trigger:1", "trigger", "out", { entityId: U(9) }),
      n("destination:1", "destination", "send", { entityId: U(10), label: "Post" }),
      n("importer:1", "importer", "in", { entityId: U(11) }),
      n("connect:svc", "service", "connect"),
    ],
    edges: [
      e("capture", "capture", "inbox"),
      e("inbox-rule", "inbox", "rule:a"),
      e("rule-route", "rule:a", "route:x"),
      e("rule-route", "rule:b", "route:x", true),
      e("rule-route", "rule:b", "route:y", true),
      e("route-type", "route:x", "type:2"),
      e("route-type", "route:y", "type:2"),
      e("route-destination", "route:x", "destination:1"),
      e("enricher-type", "enricher:1", "type:2"),
      e("type-trigger", "type:2", "trigger:1"),
      e("trigger-destination", "trigger:1", "destination:1"),
      e("importer-type", "importer:1", "type:1"),
      e("uses", "importer:1", "connect:svc"),
    ],
  };
}

describe("layoutMap", () => {
  it("puts every node in its lane's column, routes indented under their group", () => {
    const layout = layoutMap(sample());
    const at = (id: string) => layout.nodes.find((p) => p.item.id === id)!;
    expect(at("type:1").x).toBe(at("type:2").x);
    expect(at("type:1").x).toBeGreaterThan(at("route:g").x);
    expect(at("route:x").x).toBeGreaterThan(at("route:g").x);
    expect(at("route:x").width).toBeLessThan(NODE_WIDTH);
    expect(at("capture").x).toBeLessThan(laneX("sort"));
    // Routes keep their tree order.
    expect(at("route:g").y).toBeLessThan(at("route:x").y);
    expect(at("route:x").y).toBeLessThan(at("route:y").y);
    // No two nodes in a lane overlap.
    for (const a of layout.nodes) {
      for (const b of layout.nodes) {
        if (a === b || a.item.lane !== b.item.lane) continue;
        expect(a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true);
      }
    }
    expect(new Set(layout.lanes.map((l) => l.height)).size).toBe(1);
  });

  it("orders a lane by what its nodes connect to, keeping enrichers under their type", () => {
    const layout = layoutMap(sample());
    const at = (id: string) => layout.nodes.find((p) => p.item.id === id)!;
    // The second type is what the routes file into, so it comes first.
    expect(at("type:2").y).toBeLessThan(at("type:1").y);
    expect(at("enricher:1").y).toBeGreaterThan(at("type:2").y);
    expect(at("enricher:1").y).toBeLessThan(at("type:1").y);
    // Fixed sources stay on top; the dashboard stays last.
    expect(at("capture").y).toBeLessThan(at("importer:1").y);
    expect(at("dashboard").y).toBeGreaterThan(at("trigger:1").y);
  });

  it("lays out an empty workspace as lanes with placeholders", () => {
    const empty: WorkspaceMap = {
      ai: false,
      nodes: FIXED,
      edges: [e("capture", "capture", "inbox")],
    };
    expect(isEmptyMap(empty)).toBe(true);
    expect(isEmptyMap(sample())).toBe(false);
    const holders = placeholders(empty);
    expect(holders.map((p) => p.lane)).toEqual([
      "sort",
      "route",
      "store",
      "out",
      "send",
      "connect",
    ]);
    expect(placeholders(sample()).map((p) => p.lane)).toEqual([]);
    const layout = layoutMap(empty, holders);
    expect(layout.placeholders).toHaveLength(6);
    expect(layout.lanes).toHaveLength(7);
    const inbox = layout.nodes.find((p) => p.item.id === "inbox")!;
    const rulesHolder = layout.placeholders.find((p) => p.item.lane === "sort")!;
    expect(rulesHolder.y).toBeGreaterThan(inbox.y);
  });
});

describe("connectIntent", () => {
  it("maps drags to the procedure that would make the relationship", () => {
    const map = sample();
    expect(connectIntent(map, "route:y", "destination:1")).toEqual({
      kind: "route-destination",
      routeId: U(5),
      destinationId: U(10),
      replaces: null,
    });
    expect(connectIntent(map, "route:x", "type:1")).toEqual({
      kind: "route-type",
      routeId: U(4),
      typeId: U(6),
      replaces: U(7),
    });
    expect(connectIntent(map, "type:1", "destination:1")).toEqual({
      kind: "trigger",
      typeId: U(6),
      destinationId: U(10),
    });
    expect(connectIntent(map, "rule:a", "route:y")).toEqual({
      kind: "rule-route",
      ruleId: U(1),
      routeId: U(5),
    });
  });

  it("refuses drags that mean nothing or already exist", () => {
    const map = sample();
    expect(connectIntent(map, "route:x", "type:2")).toBeNull();
    expect(connectIntent(map, "route:g", "type:1")).toBeNull();
    expect(connectIntent(map, "destination:1", "type:1")).toBeNull();
    expect(connectIntent(map, "capture", "inbox")).toBeNull();
    expect(connectIntent(map, "type:1", "type:1")).toBeNull();
  });
});

describe("disconnectIntent", () => {
  it("clears route targets, deletes triggers, and narrows or deletes rules", () => {
    const map = sample();
    const edge = (id: string) => map.edges.find((x) => x.id === id)!;
    expect(disconnectIntent(map, edge("route-type:route:x->type:2"))).toEqual({
      kind: "clear-route-type",
      routeId: U(4),
    });
    expect(disconnectIntent(map, edge("trigger-destination:trigger:1->destination:1"))).toEqual({
      kind: "delete-trigger",
      triggerId: U(9),
    });
    expect(disconnectIntent(map, edge("rule-route:rule:b->route:y"))).toEqual({
      kind: "unnarrow",
      ruleId: U(2),
      routeId: U(5),
    });
    expect(disconnectIntent(map, edge("rule-route:rule:a->route:x"))).toEqual({
      kind: "delete-rule",
      ruleId: U(1),
    });
    expect(disconnectIntent(map, edge("importer-type:importer:1->type:1"))).toBeNull();
    expect(describeEdge(map, edge("route-type:route:x->type:2"))).toBe(
      "Filing an item under route:x creates a record of type Second.",
    );
  });
});

describe("helpers", () => {
  it("links nodes to their config pages", () => {
    expect(configLink({ kind: "type", entityId: U(1) })).toEqual({
      to: "/types/$typeId",
      params: { typeId: U(1) },
    });
    expect(configLink({ kind: "capture", entityId: null })).toEqual({ to: "/inbox" });
    expect(configLink({ kind: "service", entityId: null })).toBeNull();
  });

  it("highlights neighbours and shows long dependency edges on demand", () => {
    const map = sample();
    expect([...neighborhood(map, "type:2")].sort()).toEqual(
      ["enricher:1", "route:x", "route:y", "trigger:1", "type:2"].sort(),
    );
    expect(neighborhood(map, "route:g").has("route:x")).toBe(true);
    expect(
      isOnDemandEdge(
        map,
        map.edges.find((x) => x.kind === "uses")!,
      ),
    ).toBe(true);
  });

  it("suggests a trigger condition from a status field", () => {
    expect(
      suggestCondition([
        { key: "title", kind: "text", options: {} },
        {
          key: "state",
          kind: "status",
          options: { choices: [{ key: "todo" }, { key: "doing" }, { key: "done" }] },
        },
      ]),
    ).toBe('record.data.state = "done"');
    expect(suggestCondition([{ key: "title", kind: "text", options: {} }])).toBe("true");
  });
});
