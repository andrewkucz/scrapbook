/**
 * The map (ADR 0037): one read of how a workspace's pieces connect, as data flows in → stored
 * → out. Nodes are existing rows (types, routes, rules, destinations…) plus a few fixed ones
 * (capture, email, agents, the inbox, the dashboard). Edges are only relationships the data
 * model already has; the map edits them through the ordinary procedures. Not a workflow
 * engine: nothing here runs anything.
 */
import { oc } from "@orpc/contract";
import { z } from "zod";

/** Columns, left to right. */
export const MAP_LANES = ["in", "sort", "route", "store", "out", "send", "connect"] as const;
export const mapLaneSchema = z.enum(MAP_LANES);
export type MapLane = z.infer<typeof mapLaneSchema>;

export const MAP_NODE_KINDS = [
  // in
  "capture",
  "email",
  "agents",
  "importer",
  // sort
  "inbox",
  "rule",
  // route
  "route",
  // store
  "type",
  "enricher",
  // out
  "trigger",
  "digest",
  "exporter",
  "dashboard",
  // send
  "destination",
  // connect: an OpenAPI or webhook connector, a site, or a provider only accounts name
  "connector",
  "site",
  "service",
] as const;
export const mapNodeKindSchema = z.enum(MAP_NODE_KINDS);
export type MapNodeKind = z.infer<typeof mapNodeKindSchema>;

export const mapHealthSchema = z.enum(["ok", "degraded", "failing", "idle"]);
export type MapHealth = z.infer<typeof mapHealthSchema>;

export const mapNodeSchema = z.object({
  /** Stable within a workspace, e.g. `type:<uuid>`, `inbox`, `connect:<provider>`. */
  id: z.string(),
  kind: mapNodeKindSchema,
  lane: mapLaneSchema,
  /** The row behind the node (null for the fixed nodes and `service`). */
  entityId: z.uuid().nullable(),
  label: z.string(),
  /** One short line: a route's group path, an action's title, a format… */
  detail: z.string().nullable(),
  /** A type's emoji icon. */
  icon: z.string().nullable(),
  /** Route groups for routes; the type for an enricher. */
  parentId: z.string().nullable(),
  /** Groups hold child routes and never receive items themselves. */
  isGroup: z.boolean(),
  /** Off: a disabled rule or trigger, a digest that's paused, an enricher that runs by hand. */
  enabled: z.boolean(),
  /** Null when health doesn't apply (types, routes…). */
  health: mapHealthSchema.nullable(),
  /** Why the node needs attention: a failed run, a missing action, records to fix… */
  problem: z.string().nullable(),
  /** Small labelled numbers or words for its panel; the first is the node's headline. */
  facts: z.array(z.object({ label: z.string(), value: z.union([z.string(), z.number()]) })),
  /** The last time something happened here (a run, a fire, an import, a capture). */
  lastActivityAt: z.iso.datetime().nullable(),
});
export type MapNode = z.infer<typeof mapNodeSchema>;

export const MAP_EDGE_KINDS = [
  /** A capture source feeds the inbox. */
  "capture",
  /** The inbox runs every rule. */
  "inbox-rule",
  /** A rule picks (`route`) or narrows to (`narrow`) a route. */
  "rule-route",
  /** Applying a route creates a record of a type. */
  "route-type",
  /** Applying a route sends to a destination. */
  "route-destination",
  /** An importer creates and updates records of a type. */
  "importer-type",
  /** An enricher fills a type's fields. */
  "enricher-type",
  /** A trigger watches a type… */
  "type-trigger",
  /** …and sends to a destination. */
  "trigger-destination",
  /** A dashboard tile shows a type (to the dashboard, or to a digest that includes the tile). */
  "type-tile",
  /** A digest sends through a destination. */
  "digest-destination",
  /** An exporter renders a type as a file. */
  "type-exporter",
  /** A destination, enricher or importer uses a connection (its connector or account). */
  "uses",
] as const;
export const mapEdgeKindSchema = z.enum(MAP_EDGE_KINDS);
export type MapEdgeKind = z.infer<typeof mapEdgeKindSchema>;

export const mapEdgeSchema = z.object({
  id: z.string(),
  kind: mapEdgeKindSchema,
  source: z.string(),
  target: z.string(),
  /** `rule-route`: the rule narrows to this route among others, instead of picking it. */
  narrow: z.boolean(),
  /** Optional words on the edge, e.g. an account label. */
  label: z.string().nullable(),
});
export type MapEdge = z.infer<typeof mapEdgeSchema>;

export const workspaceMapSchema = z.object({
  nodes: z.array(mapNodeSchema),
  edges: z.array(mapEdgeSchema),
  /** Whether the classifier's LLM step runs (workspace setting and server key). */
  ai: z.boolean(),
});
export type WorkspaceMap = z.infer<typeof workspaceMapSchema>;

const map = {
  get: oc
    .route({
      method: "GET",
      path: "/map",
      tags: ["map"],
      summary: "How the workspace's sources, routes, types and destinations connect",
    })
    .output(workspaceMapSchema),
};

export const mapContract = { map };
