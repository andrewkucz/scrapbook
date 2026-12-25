/**
 * Pure helpers for the map (ADR 0037): the lanes, a lane-by-lane layout, where each node's
 * config page is, and what drawing or removing an edge means in terms of the existing
 * procedures. No React and no requests here, so it's all unit-tested.
 */
import {
  MAP_LANES,
  type MapEdge,
  type MapEdgeKind,
  type MapLane,
  type MapNode,
  type WorkspaceMap,
} from "@scrapbook/contract";

// ---------- Lanes ----------

export type LaneAdd =
  | { label: string; to: LinkTarget }
  | { label: string; action: "addStarterRoutes" };

export type LaneInfo = { lane: MapLane; title: string; hint: string; add: LaneAdd[] };

/** Columns, left to right: data comes in, gets sorted and routed, is stored, then goes out. */
export const LANES: LaneInfo[] = [
  {
    lane: "in",
    title: "In",
    hint: "Where things come from",
    add: [
      { label: "Import", to: { to: "/importers/new" } },
      { label: "Agent token", to: { to: "/settings/agents" } },
      { label: "Email intake", to: { to: "/settings/workspace" } },
    ],
  },
  {
    lane: "sort",
    title: "Sort",
    hint: "Rules first, then the classifier, then triage",
    add: [{ label: "Rule", to: { to: "/rules/new" } }],
  },
  {
    lane: "route",
    title: "Categories",
    hint: "What filing an item does",
    add: [
      { label: "Category", to: { to: "/routes/new" } },
      { label: "Starter categories and rules", action: "addStarterRoutes" },
    ],
  },
  {
    lane: "store",
    title: "Store",
    hint: "Types hold your records",
    add: [
      { label: "Type", to: { to: "/types/new" } },
      { label: "Type from the library", to: { to: "/types/library" } },
      { label: "Lookup", to: { to: "/enrichers/new" } },
    ],
  },
  {
    lane: "out",
    title: "Out",
    hint: "When records leave, and where they show",
    add: [
      { label: "Trigger", to: { to: "/triggers/new" } },
      { label: "Digest", to: { to: "/digests/new" } },
      { label: "Export", to: { to: "/exporters/new" } },
      { label: "Home tile", to: { to: "/dashboard" } },
    ],
  },
  {
    lane: "send",
    title: "Destinations",
    hint: "Actions in other apps",
    add: [{ label: "Destination", to: { to: "/destinations/new" } }],
  },
  {
    lane: "connect",
    title: "Connections",
    hint: "Apps, websites and accounts",
    add: [
      { label: "OpenAPI app", to: { to: "/connectors/new" } },
      { label: "Webhook", to: { to: "/connectors/new", search: { kind: "webhook" } } },
      { label: "Website", to: { to: "/sites/new" } },
    ],
  },
];

/** Shown in a lane that has none of its main kind yet. */
export type MapPlaceholder = {
  id: string;
  lane: MapLane;
  title: string;
  hint: string;
  add: LaneAdd;
};

export function placeholders(map: WorkspaceMap): MapPlaceholder[] {
  const has = (...kinds: MapNode["kind"][]) => map.nodes.some((n) => kinds.includes(n.kind));
  const out: MapPlaceholder[] = [];
  if (!has("rule")) {
    out.push({
      id: "placeholder:sort",
      lane: "sort",
      title: "No rules yet",
      hint: "Rules file items by host, text or signals before any AI runs.",
      add: { label: "Add a rule", to: { to: "/rules/new" } },
    });
  }
  if (!has("route")) {
    out.push({
      id: "placeholder:route",
      lane: "route",
      title: "Start here: categories",
      hint: "A category says what filing an item does: make a record, send it, or both.",
      add: { label: "Add starter categories", action: "addStarterRoutes" },
    });
  }
  if (!has("type")) {
    out.push({
      id: "placeholder:store",
      lane: "store",
      title: "No types yet",
      hint: "A type is a list of records with your fields, e.g. a reading list.",
      add: { label: "Pick from the library", to: { to: "/types/library" } },
    });
  }
  if (!has("trigger", "digest", "exporter")) {
    out.push({
      id: "placeholder:out",
      lane: "out",
      title: "Nothing goes out on its own",
      hint: "Drag from a type to a destination to send its records when they change.",
      add: { label: "Add a trigger", to: { to: "/triggers/new" } },
    });
  }
  if (!has("destination")) {
    out.push({
      id: "placeholder:send",
      lane: "send",
      title: "No destinations yet",
      hint: "A destination is one action in another app, with an account and a mapping.",
      add: { label: "Add a destination", to: { to: "/destinations/new" } },
    });
  }
  if (!has("connector", "site", "service")) {
    out.push({
      id: "placeholder:connect",
      lane: "connect",
      title: "No connections yet",
      hint: "Add an app's OpenAPI spec, a webhook (n8n…) or a website you sign in to.",
      add: { label: "Add an app", to: { to: "/connectors/new" } },
    });
  }
  return out;
}

/** A fresh workspace: nothing configured beyond the fixed nodes. */
export function isEmptyMap(map: WorkspaceMap): boolean {
  return !map.nodes.some((n) => ["type", "route", "destination", "rule"].includes(n.kind));
}

// ---------- Layout ----------

export const NODE_WIDTH = 236;
export const LANE_GAP = 64;
export const LANE_PADDING = 14;
export const LANE_HEADER = 76;
const ROW_GAP = 10;
const INDENT = 14;

export function nodeHeight(n: Pick<MapNode, "kind" | "isGroup">): number {
  if (n.kind === "enricher") return 44;
  if (n.kind === "route" && n.isGroup) return 40;
  return 74;
}

export const PLACEHOLDER_HEIGHT = 118;

export function laneX(lane: MapLane): number {
  return MAP_LANES.indexOf(lane) * (NODE_WIDTH + 2 * LANE_PADDING + LANE_GAP);
}

export type Placed<T> = { item: T; x: number; y: number; width: number; height: number };

export type MapLayout = {
  nodes: Placed<MapNode>[];
  placeholders: Placed<MapPlaceholder>[];
  lanes: { lane: MapLane; x: number; width: number; height: number }[];
};

/** How deep a route sits in its tree, or 1 for an enricher under its type. */
function depth(n: MapNode, byId: Map<string, MapNode>): number {
  if (n.kind === "enricher") return 1;
  let d = 0;
  const seen = new Set<string>();
  for (let p = n.parentId; p && !seen.has(p); p = byId.get(p)?.parentId ?? null) {
    seen.add(p);
    d++;
  }
  return d;
}

type Unit = { items: (MapNode | MapPlaceholder)[]; sortable: boolean; pinLast?: boolean };

const isNode = (x: MapNode | MapPlaceholder): x is MapNode => "kind" in x;

/**
 * Groups each lane's nodes into units that move together (a type and its enrichers) and
 * marks which may be reordered. The sort and route lanes keep the server's order (inbox first,
 * rules by priority, routes in tree order).
 */
function laneUnits(lane: MapLane, nodes: MapNode[], extra: MapPlaceholder[]): Unit[] {
  const mine = nodes.filter((n) => n.lane === lane);
  const tail: Unit[] = extra
    .filter((p) => p.lane === lane)
    .map((p) => ({ items: [p], sortable: false, pinLast: true }));
  if (lane === "sort" || lane === "route") {
    return [...mine.map((n) => ({ items: [n], sortable: false })), ...tail];
  }
  if (lane === "store") {
    const enrichers = mine.filter((n) => n.kind === "enricher");
    const units = mine
      .filter((n) => n.kind !== "enricher")
      .map((t) => ({
        items: [t, ...enrichers.filter((e) => e.parentId === t.id)],
        sortable: true,
      }));
    const orphans = enrichers.filter((e) => !mine.some((t) => t.id === e.parentId));
    return [...units, ...orphans.map((n) => ({ items: [n], sortable: true })), ...tail];
  }
  const fixed = ["capture", "email", "agents"];
  return [
    ...mine.filter((n) => fixed.includes(n.kind)).map((n) => ({ items: [n], sortable: false })),
    ...mine
      .filter((n) => !fixed.includes(n.kind))
      .map((n) => ({ items: [n], sortable: true, pinLast: n.kind === "dashboard" })),
    ...tail,
  ];
}

const heightOf = (x: MapNode | MapPlaceholder) => (isNode(x) ? nodeHeight(x) : PLACEHOLDER_HEIGHT);

/**
 * Lane-by-lane layout: fixed columns, and within a column the nodes ordered by the average
 * height of what they connect to (a few barycenter sweeps), so most edges run roughly
 * level. Routes keep their tree order and indent under their group.
 */
export function layoutMap(map: WorkspaceMap, extra: MapPlaceholder[] = []): MapLayout {
  const byId = new Map(map.nodes.map((n) => [n.id, n]));
  const neighbors = new Map<string, string[]>();
  for (const e of map.edges) {
    neighbors.set(e.source, [...(neighbors.get(e.source) ?? []), e.target]);
    neighbors.set(e.target, [...(neighbors.get(e.target) ?? []), e.source]);
  }
  const units = new Map(MAP_LANES.map((l) => [l, laneUnits(l, map.nodes, extra)]));
  const centers = new Map<string, number>();

  const stack = (lane: MapLane) => {
    let y = LANE_HEADER;
    for (const u of units.get(lane)!) {
      for (const item of u.items) {
        const h = heightOf(item);
        centers.set(item.id, y + h / 2);
        y += h + ROW_GAP;
      }
    }
    return y;
  };
  for (const lane of MAP_LANES) stack(lane);

  const barycenter = (u: Unit, lane: MapLane): number => {
    const ys = u.items.flatMap((item) =>
      (neighbors.get(item.id) ?? []).flatMap((id) => {
        const other = byId.get(id);
        const c = centers.get(id);
        return other && other.lane !== lane && c !== undefined ? [c] : [];
      }),
    );
    return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : Number.POSITIVE_INFINITY;
  };

  const sweep: MapLane[] = ["store", "in", "out", "send", "connect"];
  for (let pass = 0; pass < 4; pass++) {
    for (const lane of sweep) {
      const list = units.get(lane)!;
      const fixedHead = list.filter((u) => !u.sortable && !u.pinLast);
      const sortable = list.filter((u) => u.sortable && !u.pinLast);
      const pinned = list.filter((u) => u.pinLast);
      const keyed = sortable.map((u, i) => ({ u, i, b: barycenter(u, lane) }));
      keyed.sort((a, b) => a.b - b.b || a.i - b.i);
      units.set(lane, [...fixedHead, ...keyed.map((k) => k.u), ...pinned]);
      stack(lane);
    }
  }

  const bottoms = MAP_LANES.map((l) => stack(l));
  const height = Math.max(...bottoms, LANE_HEADER + PLACEHOLDER_HEIGHT) + LANE_PADDING;

  const placedNodes: Placed<MapNode>[] = [];
  const placedHolders: Placed<MapPlaceholder>[] = [];
  for (const lane of MAP_LANES) {
    const x0 = laneX(lane) + LANE_PADDING;
    for (const u of units.get(lane)!) {
      for (const item of u.items) {
        const h = heightOf(item);
        const y = centers.get(item.id)! - h / 2;
        if (isNode(item)) {
          const indent = Math.min(depth(item, byId), 3) * INDENT;
          placedNodes.push({ item, x: x0 + indent, y, width: NODE_WIDTH - indent, height: h });
        } else {
          placedHolders.push({ item, x: x0, y, width: NODE_WIDTH, height: h });
        }
      }
    }
  }

  return {
    nodes: placedNodes,
    placeholders: placedHolders,
    lanes: MAP_LANES.map((lane) => ({
      lane,
      x: laneX(lane),
      width: NODE_WIDTH + 2 * LANE_PADDING,
      height,
    })),
  };
}

// ---------- Links ----------

/** A typed link to an app page, like `RunOrigin` in lib/automation. */
export type LinkTarget =
  | { to: "/inbox" | "/dashboard" | "/settings/workspace" | "/settings/agents" | "/connectors" }
  | {
      to:
        | "/importers/new"
        | "/rules/new"
        | "/routes/new"
        | "/types/new"
        | "/types/library"
        | "/enrichers/new"
        | "/triggers/new"
        | "/digests/new"
        | "/exporters/new"
        | "/destinations/new"
        | "/connectors/new"
        | "/sites/new";
      search?: Record<string, string>;
    }
  | { to: "/importers/$importerId"; params: { importerId: string } }
  | { to: "/rules/$ruleId"; params: { ruleId: string } }
  | { to: "/routes/$routeId"; params: { routeId: string } }
  | { to: "/types/$typeId"; params: { typeId: string } }
  | { to: "/enrichers/$enricherId"; params: { enricherId: string } }
  | { to: "/triggers/$triggerId"; params: { triggerId: string } }
  | { to: "/digests/$digestId"; params: { digestId: string } }
  | { to: "/exporters/$exporterId"; params: { exporterId: string } }
  | { to: "/destinations/$destinationId"; params: { destinationId: string } }
  | { to: "/connectors/$connectorId"; params: { connectorId: string } }
  | { to: "/sites/$siteId"; params: { siteId: string } };

/** The page where a node is configured; null for an account-only service. */
export function configLink(n: Pick<MapNode, "kind" | "entityId">): LinkTarget | null {
  const id = n.entityId;
  switch (n.kind) {
    case "capture":
    case "inbox":
      return { to: "/inbox" };
    case "email":
      return { to: "/settings/workspace" };
    case "agents":
      return { to: "/settings/agents" };
    case "dashboard":
      return { to: "/dashboard" };
    case "service":
      return null;
  }
  if (!id) return null;
  switch (n.kind) {
    case "importer":
      return { to: "/importers/$importerId", params: { importerId: id } };
    case "rule":
      return { to: "/rules/$ruleId", params: { ruleId: id } };
    case "route":
      return { to: "/routes/$routeId", params: { routeId: id } };
    case "type":
      return { to: "/types/$typeId", params: { typeId: id } };
    case "enricher":
      return { to: "/enrichers/$enricherId", params: { enricherId: id } };
    case "trigger":
      return { to: "/triggers/$triggerId", params: { triggerId: id } };
    case "digest":
      return { to: "/digests/$digestId", params: { digestId: id } };
    case "exporter":
      return { to: "/exporters/$exporterId", params: { exporterId: id } };
    case "destination":
      return { to: "/destinations/$destinationId", params: { destinationId: id } };
    case "connector":
      return { to: "/connectors/$connectorId", params: { connectorId: id } };
    case "site":
      return { to: "/sites/$siteId", params: { siteId: id } };
  }
}

/** Shortcuts in a node's panel: things to add that start from it. */
export function nodeShortcuts(n: MapNode): LaneAdd[] {
  if (n.kind === "type" && n.entityId) {
    const typeId = n.entityId;
    return [
      { label: "Trigger", to: { to: "/triggers/new", search: { typeId } } },
      { label: "Import", to: { to: "/importers/new", search: { typeId } } },
      { label: "Lookup", to: { to: "/enrichers/new", search: { typeId } } },
      { label: "Export", to: { to: "/exporters/new", search: { typeId } } },
      { label: "Destination for this type", to: { to: "/destinations/new", search: { typeId } } },
    ];
  }
  if (n.kind === "route" && n.isGroup && n.entityId) {
    return [
      {
        label: "Category in this group",
        to: { to: "/routes/new", search: { parentId: n.entityId } },
      },
    ];
  }
  return [];
}

// ---------- Drawing and removing edges ----------

export type MapIndex = { byId: Map<string, MapNode> };

export function indexMap(map: WorkspaceMap): MapIndex {
  return { byId: new Map(map.nodes.map((n) => [n.id, n])) };
}

/** What dragging from one node to another would do, or null when it means nothing. */
export type ConnectIntent =
  | { kind: "route-type"; routeId: string; typeId: string; replaces: string | null }
  | { kind: "route-destination"; routeId: string; destinationId: string; replaces: string | null }
  | { kind: "trigger"; typeId: string; destinationId: string }
  | { kind: "trigger-destination"; triggerId: string; destinationId: string }
  | { kind: "rule-route"; ruleId: string; routeId: string }
  | { kind: "digest-destination"; digestId: string; destinationId: string };

export function connectIntent(
  map: WorkspaceMap,
  sourceId: string,
  targetId: string,
): ConnectIntent | null {
  const { byId } = indexMap(map);
  const s = byId.get(sourceId);
  const t = byId.get(targetId);
  if (!s?.entityId || !t?.entityId || s.id === t.id) return null;
  const exists = (kind: MapEdgeKind) =>
    map.edges.some((e) => e.kind === kind && e.source === s.id && e.target === t.id);
  const current = (kind: MapEdgeKind) =>
    map.edges.find((e) => e.kind === kind && e.source === s.id)?.target ?? null;
  const entityOf = (nodeId: string | null) =>
    nodeId ? (byId.get(nodeId)?.entityId ?? null) : null;

  if (s.kind === "route" && !s.isGroup) {
    if (t.kind === "type" && !exists("route-type")) {
      return {
        kind: "route-type",
        routeId: s.entityId,
        typeId: t.entityId,
        replaces: entityOf(current("route-type")),
      };
    }
    if (t.kind === "destination" && !exists("route-destination")) {
      return {
        kind: "route-destination",
        routeId: s.entityId,
        destinationId: t.entityId,
        replaces: entityOf(current("route-destination")),
      };
    }
  }
  // Several triggers between the same type and destination are fine (different conditions).
  if (s.kind === "type" && t.kind === "destination") {
    return { kind: "trigger", typeId: s.entityId, destinationId: t.entityId };
  }
  if (s.kind === "trigger" && t.kind === "destination" && !exists("trigger-destination")) {
    return { kind: "trigger-destination", triggerId: s.entityId, destinationId: t.entityId };
  }
  if (s.kind === "rule" && t.kind === "route" && !exists("rule-route")) {
    return { kind: "rule-route", ruleId: s.entityId, routeId: t.entityId };
  }
  if (s.kind === "digest" && t.kind === "destination" && !exists("digest-destination")) {
    return { kind: "digest-destination", digestId: s.entityId, destinationId: t.entityId };
  }
  return null;
}

/** Node kinds a drag can start from, and the kinds it can end on. */
export const CONNECTABLE_FROM: MapNode["kind"][] = ["route", "type", "trigger", "rule", "digest"];
export const CONNECTABLE_TO: MapNode["kind"][] = ["type", "destination", "route"];

/** What removing an edge would do, or null when the map can't change it (the panel explains). */
export type DisconnectIntent =
  | { kind: "clear-route-type"; routeId: string }
  | { kind: "clear-route-destination"; routeId: string }
  | { kind: "delete-trigger"; triggerId: string }
  | { kind: "delete-rule"; ruleId: string }
  | { kind: "unnarrow"; ruleId: string; routeId: string };

export function disconnectIntent(map: WorkspaceMap, edge: MapEdge): DisconnectIntent | null {
  const { byId } = indexMap(map);
  const s = byId.get(edge.source);
  const t = byId.get(edge.target);
  if (!s || !t) return null;
  switch (edge.kind) {
    case "route-type":
      return s.entityId ? { kind: "clear-route-type", routeId: s.entityId } : null;
    case "route-destination":
      return s.entityId ? { kind: "clear-route-destination", routeId: s.entityId } : null;
    case "type-trigger":
      return t.entityId ? { kind: "delete-trigger", triggerId: t.entityId } : null;
    case "trigger-destination":
      return s.entityId ? { kind: "delete-trigger", triggerId: s.entityId } : null;
    case "rule-route": {
      if (!s.entityId || !t.entityId) return null;
      // A narrowing rule with other routes left keeps them; otherwise the rule has no outcome.
      const others = map.edges.filter(
        (e) => e.kind === "rule-route" && e.source === s.id && e.target !== t.id,
      );
      return edge.narrow && others.length > 0
        ? { kind: "unnarrow", ruleId: s.entityId, routeId: t.entityId }
        : { kind: "delete-rule", ruleId: s.entityId };
    }
    default:
      return null;
  }
}

/** One sentence on what an edge means, for its panel. */
export function describeEdge(map: WorkspaceMap, edge: MapEdge): string {
  const { byId } = indexMap(map);
  const s = byId.get(edge.source)?.label ?? "?";
  const t = byId.get(edge.target)?.label ?? "?";
  switch (edge.kind) {
    case "capture":
      return `${s} puts items in the inbox.`;
    case "inbox-rule":
      return `Every new inbox item is checked against the rule "${t}".`;
    case "rule-route":
      return edge.narrow
        ? `The rule "${s}" narrows the choice to a few categories, including ${t}.`
        : `The rule "${s}" files matching items under ${t}.`;
    case "route-type":
      return `Filing an item under ${s} creates a record of type ${t}.`;
    case "route-destination":
      return `Filing an item under ${s} sends it to ${t}.`;
    case "importer-type":
      return `The import "${s}" creates and updates ${t} records.`;
    case "enricher-type":
      return `"${s}" fills fields of ${t} records from an outside source.`;
    case "type-trigger":
      return `The trigger "${t}" watches ${s} records.`;
    case "trigger-destination":
      return `When its condition becomes true, "${s}" sends the record to ${t}.`;
    case "type-tile":
      return `${t} shows ${s} records in a tile.`;
    case "digest-destination":
      return `The digest "${s}" is sent through ${t}.`;
    case "type-exporter":
      return `"${t}" renders ${s} records as a file.`;
    case "uses":
      return edge.label ? `${s} uses ${t} (account: ${edge.label}).` : `${s} uses ${t}.`;
  }
}

/** Edges drawn faintly: context rather than the main flow. */
export function isQuietEdge(edge: Pick<MapEdge, "kind">): boolean {
  return ["inbox-rule", "enricher-type", "type-tile", "uses"].includes(edge.kind);
}

/** Long dependency edges that only show while one of their ends is selected. */
export function isOnDemandEdge(map: WorkspaceMap, edge: MapEdge): boolean {
  if (edge.kind !== "uses") return false;
  const s = indexMap(map).byId.get(edge.source);
  return s?.kind === "enricher" || s?.kind === "importer";
}

/** The node and everything one edge away, for highlighting a selection. */
export function neighborhood(map: WorkspaceMap, id: string): Set<string> {
  const out = new Set([id]);
  for (const e of map.edges) {
    if (e.source === id) out.add(e.target);
    if (e.target === id) out.add(e.source);
  }
  // A group's routes count as its neighbours, so selecting a group lights up its tree.
  for (const n of map.nodes) if (n.parentId === id) out.add(n.id);
  return out;
}

// ---------- Triggers drawn on the map ----------

type FieldLike = { key: string; kind: string; options: Record<string, unknown> };

/**
 * A sensible first condition for a new trigger: the end of the type's first status field
 * (e.g. "done"), else `true` (every new record).
 */
export function suggestCondition(fields: FieldLike[]): string {
  const status = fields.find((f) => f.kind === "status");
  const choices = (status?.options.choices ?? []) as { key: string }[];
  const last = choices.at(-1);
  return status && last ? `record.data.${status.key} = ${JSON.stringify(last.key)}` : "true";
}

/** "Clips → Post it". */
export function suggestTriggerName(typeName: string, destinationName: string): string {
  return `${typeName} → ${destinationName}`.slice(0, 200);
}

// ---------- Confirming a change ----------

export type ChangeSummary = {
  title: string;
  body: string;
  confirmLabel: string;
  destructive: boolean;
};

const labelOf = (map: WorkspaceMap, kind: MapNode["kind"], entityId: string | null) =>
  map.nodes.find((n) => n.kind === kind && n.entityId === entityId)?.label ?? "?";

/** What the confirm dialog says before a drawn edge is saved. */
export function connectSummary(map: WorkspaceMap, intent: ConnectIntent): ChangeSummary {
  const l = (kind: MapNode["kind"], id: string | null) => labelOf(map, kind, id);
  switch (intent.kind) {
    case "route-type":
      return {
        title: `Create ${l("type", intent.typeId)} records from ${l("route", intent.routeId)}?`,
        body: intent.replaces
          ? `Items filed under this category will become ${l("type", intent.typeId)} records instead of ${l("type", intent.replaces)} records. Existing records stay as they are. If the category has its own record mapping, check it fits the new type.`
          : `Items filed under this category will become ${l("type", intent.typeId)} records.`,
        confirmLabel: intent.replaces ? "Change type" : "Connect",
        destructive: false,
      };
    case "route-destination":
      return {
        title: `Send ${l("route", intent.routeId)} items to ${l("destination", intent.destinationId)}?`,
        body: intent.replaces
          ? `This replaces ${l("destination", intent.replaces)} as the category's destination.`
          : "Each item filed under this category will also be sent there (logged in the send log).",
        confirmLabel: intent.replaces ? "Change destination" : "Connect",
        destructive: false,
      };
    case "trigger-destination":
      return {
        title: `Send "${l("trigger", intent.triggerId)}" to ${l("destination", intent.destinationId)}?`,
        body: "The trigger keeps its type and condition and sends to this destination from now on.",
        confirmLabel: "Change destination",
        destructive: false,
      };
    case "digest-destination":
      return {
        title: `Send "${l("digest", intent.digestId)}" through ${l("destination", intent.destinationId)}?`,
        body: "The digest keeps its tiles and schedule and is sent through this destination from now on.",
        confirmLabel: "Change destination",
        destructive: false,
      };
    case "rule-route":
      return {
        title: `Point "${l("rule", intent.ruleId)}" at ${l("route", intent.routeId)}?`,
        body: "A rule that picks one category will pick this one instead. A narrowing rule adds it to its categories.",
        confirmLabel: "Connect",
        destructive: false,
      };
    case "trigger":
      return {
        title: `Send ${l("type", intent.typeId)} records to ${l("destination", intent.destinationId)}`,
        body: "A trigger sends a record when its condition becomes true.",
        confirmLabel: "Add trigger",
        destructive: false,
      };
  }
}

/** What the confirm dialog says before an edge is removed. */
export function disconnectSummary(map: WorkspaceMap, intent: DisconnectIntent): ChangeSummary {
  const l = (kind: MapNode["kind"], id: string | null) => labelOf(map, kind, id);
  switch (intent.kind) {
    case "clear-route-type":
      return {
        title: `Stop creating records from ${l("route", intent.routeId)}?`,
        body: "Items filed under this category won't become typed records any more (without a destination they're saved untyped). Existing records stay.",
        confirmLabel: "Disconnect",
        destructive: true,
      };
    case "clear-route-destination":
      return {
        title: `Stop sending ${l("route", intent.routeId)} items?`,
        body: "Items filed under this category won't be sent to the destination any more. Past sends stay in the send log.",
        confirmLabel: "Disconnect",
        destructive: true,
      };
    case "delete-trigger":
      return {
        title: `Delete the trigger "${l("trigger", intent.triggerId)}"?`,
        body: "Records stop being sent when they match. Past sends stay in the send log.",
        confirmLabel: "Delete trigger",
        destructive: true,
      };
    case "delete-rule":
      return {
        title: `Delete the rule "${l("rule", intent.ruleId)}"?`,
        body: "This is its only category, so the rule goes. Matching items then go to the classifier or triage.",
        confirmLabel: "Delete rule",
        destructive: true,
      };
    case "unnarrow":
      return {
        title: `Remove ${l("route", intent.routeId)} from "${l("rule", intent.ruleId)}"?`,
        body: "The rule keeps narrowing to its other categories.",
        confirmLabel: "Remove",
        destructive: true,
      };
  }
}
