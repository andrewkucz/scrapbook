/**
 * The workspace map (ADR 0037): nodes for every piece, edges only for relationships the rows
 * hold, and nothing from another workspace.
 */
import { createTestDb } from "@scrapbook/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { createAccount } from "./accounts";
import { createConnector, listConnectorActions } from "./connectors";
import { createTile } from "./dashboard";
import { createDestination } from "./destinations";
import { createDigest } from "./digests";
import { ENRICHER_PRESETS, createEnricher } from "./enrichers";
import { createExporter } from "./exporters";
import { createImporter } from "./importers";
import { getWorkspaceMap, mapNodeId } from "./map";
import { createRoute } from "./routes";
import { createRule } from "./rules";
import { WorkspaceScope } from "./scope";
import { SecretBox } from "./secrets";
import { createTestUser } from "./test-helpers";
import { createTrigger } from "./triggers";
import { createType } from "./types";
import { type Workspace, createWorkspace } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

describe("workspace map", () => {
  let scope: WorkspaceScope;
  let ws: Workspace;
  let other: { scope: WorkspaceScope; ws: Workspace };
  const ids = {} as Record<
    | "type"
    | "group"
    | "leaf"
    | "sibling"
    | "dest"
    | "pick"
    | "narrow"
    | "trigger"
    | "importer"
    | "exporter"
    | "enricher"
    | "digest",
    string
  >;

  beforeAll(async () => {
    const user = await createTestUser(db);
    ws = await createWorkspace(db, user.id, { key: "map_main", name: "Map" });
    scope = new WorkspaceScope(db, ws.id);
    const otherWs = await createWorkspace(db, user.id, { key: "map_other", name: "Other" });
    other = { ws: otherWs, scope: new WorkspaceScope(db, otherWs.id) };
    const box = new SecretBox(Buffer.alloc(32, 7).toString("base64"));

    ids.type = (
      await createType(scope, ws, {
        name: "Clips",
        icon: "🎬",
        fields: [
          { key: "title", name: "Title", kind: "text", options: {} },
          { key: "link", name: "Link", kind: "url", options: {} },
        ],
      })
    ).id;
    const hook = await createConnector(scope, {
      name: "Hooks",
      kind: "webhook",
      webhookUrl: "https://hooks.example/in",
    });
    const [action] = await listConnectorActions(scope, hook.id);
    const signing = await createAccount(scope, box, {
      provider: hook.provider,
      label: "Signing key",
      credential: { type: "hmac", secret: "a-long-shared-signing-secret" },
    });
    ids.dest = (
      await createDestination(scope, {
        name: "Post it",
        actionId: action!.id,
        accountId: signing.id,
        mapping: `{"title": record.title}`,
      })
    ).id;

    ids.group = (await createRoute(scope, { label: "Watch" })).id;
    ids.leaf = (
      await createRoute(scope, {
        label: "Clip",
        parentId: ids.group,
        typeId: ids.type,
        destinationId: ids.dest,
      })
    ).id;
    ids.sibling = (await createRoute(scope, { label: "Other", parentId: ids.group })).id;

    ids.pick = (
      await createRule(scope, {
        name: "Video host",
        condition: `host = "video.example"`,
        outcome: { kind: "route", routeId: ids.leaf },
      })
    ).id;
    ids.narrow = (
      await createRule(scope, {
        name: "Anything to watch",
        condition: `$contains(text, "watch")`,
        outcome: { kind: "narrow", routeIds: [ids.leaf, ids.sibling] },
      })
    ).id;

    ids.trigger = (
      await createTrigger(scope, {
        name: "Every clip",
        typeId: ids.type,
        condition: "true",
        destinationId: ids.dest,
      })
    ).id;

    const apiKey = await createAccount(scope, box, {
      provider: "clipsapi",
      label: "Clips API key",
      credential: { type: "bearer", token: "secret-token" },
    });
    ids.importer = (
      await createImporter(scope, {
        name: "Clips feed",
        typeId: ids.type,
        format: "api",
        source: { url: "https://api.example/clips" },
        accountId: apiKey.id,
        mapping: `{"title": row.name}`,
      })
    ).id;
    ids.exporter = (
      await createExporter(scope, {
        name: "Clips CSV",
        typeId: ids.type,
        format: "csv",
        mapping: `{"Title": record.title}`,
      })
    ).id;
    const p = ENRICHER_PRESETS.find((x) => x.kind === "http")!;
    ids.enricher = (
      await createEnricher(scope, {
        name: "Look it up",
        provider: p.provider,
        kind: p.kind,
        config: p.config,
        typeId: ids.type,
        query: p.query,
        mapping: p.mapping,
      })
    ).id;
    const tile = await createTile(scope, {
      name: "Recent clips",
      kind: "records",
      config: { typeId: ids.type },
    });
    ids.digest = (
      await createDigest(scope, {
        name: "Daily clips",
        destinationId: ids.dest,
        tileIds: [tile.id],
      })
    ).id;
  });

  it("has a node for every piece, in its lane", async () => {
    const map = await getWorkspaceMap(scope, ws, { aiConfigured: false });
    const byId = new Map(map.nodes.map((n) => [n.id, n]));
    expect(map.ai).toBe(false);

    expect(byId.get("capture")).toMatchObject({ kind: "capture", lane: "in" });
    expect(byId.get("inbox")).toMatchObject({ kind: "inbox", lane: "sort" });
    expect(byId.get("dashboard")).toMatchObject({ kind: "dashboard", lane: "out" });
    expect(byId.get(mapNodeId.type(ids.type))).toMatchObject({
      kind: "type",
      lane: "store",
      entityId: ids.type,
      label: "Clips",
      icon: "🎬",
    });
    expect(byId.get(mapNodeId.route(ids.group))).toMatchObject({ isGroup: true, parentId: null });
    expect(byId.get(mapNodeId.route(ids.leaf))).toMatchObject({
      isGroup: false,
      parentId: mapNodeId.route(ids.group),
      detail: "Watch",
      problem: null,
    });
    // A leaf with no target says so.
    expect(byId.get(mapNodeId.route(ids.sibling))!.problem).toMatch(/untyped/);
    expect(byId.get(mapNodeId.destination(ids.dest))).toMatchObject({
      lane: "send",
      health: "idle",
    });
    expect(byId.get(mapNodeId.connection("hooks"))).toMatchObject({
      kind: "connector",
      lane: "connect",
      health: "idle",
    });
    // A provider only an account names becomes a service node.
    expect(byId.get(mapNodeId.connection("clipsapi"))).toMatchObject({
      kind: "service",
      detail: "1 account",
    });
    expect(byId.get(mapNodeId.enricher(ids.enricher))).toMatchObject({
      lane: "store",
      parentId: mapNodeId.type(ids.type),
    });
    expect(byId.get(mapNodeId.importer(ids.importer))).toMatchObject({
      lane: "in",
      health: "idle",
    });
  });

  it("draws only the relationships the rows hold", async () => {
    const map = await getWorkspaceMap(scope, ws, { aiConfigured: false });
    const has = (kind: string, source: string, target: string) =>
      map.edges.find((e) => e.kind === kind && e.source === source && e.target === target);

    const type = mapNodeId.type(ids.type);
    const leaf = mapNodeId.route(ids.leaf);
    const dest = mapNodeId.destination(ids.dest);
    expect(has("capture", "email", "inbox")).toBeTruthy();
    expect(has("inbox-rule", "inbox", mapNodeId.rule(ids.pick))).toBeTruthy();
    expect(has("rule-route", mapNodeId.rule(ids.pick), leaf)).toMatchObject({ narrow: false });
    expect(
      has("rule-route", mapNodeId.rule(ids.narrow), mapNodeId.route(ids.sibling)),
    ).toMatchObject({ narrow: true });
    expect(has("route-type", leaf, type)).toBeTruthy();
    expect(has("route-destination", leaf, dest)).toBeTruthy();
    expect(has("type-trigger", type, mapNodeId.trigger(ids.trigger))).toBeTruthy();
    expect(has("trigger-destination", mapNodeId.trigger(ids.trigger), dest)).toBeTruthy();
    expect(has("importer-type", mapNodeId.importer(ids.importer), type)).toBeTruthy();
    expect(
      has("uses", mapNodeId.importer(ids.importer), mapNodeId.connection("clipsapi")),
    ).toMatchObject({ label: "Clips API key" });
    expect(has("enricher-type", mapNodeId.enricher(ids.enricher), type)).toBeTruthy();
    expect(has("type-exporter", type, mapNodeId.exporter(ids.exporter))).toBeTruthy();
    expect(has("type-tile", type, mapNodeId.digest(ids.digest))).toBeTruthy();
    expect(has("type-tile", type, "dashboard")).toBeTruthy();
    expect(has("digest-destination", mapNodeId.digest(ids.digest), dest)).toBeTruthy();
    expect(has("uses", dest, mapNodeId.connection("hooks"))).toMatchObject({
      label: "Signing key",
    });
    // The group itself has no target, so nothing leaves it.
    expect(map.edges.filter((e) => e.source === mapNodeId.route(ids.group))).toEqual([]);
    // Every edge joins two nodes on the map, and ids are unique.
    const nodeIds = new Set(map.nodes.map((n) => n.id));
    for (const e of map.edges) {
      expect(nodeIds.has(e.source) && nodeIds.has(e.target)).toBe(true);
    }
    expect(new Set(map.edges.map((e) => e.id)).size).toBe(map.edges.length);
  });

  it("never shows another workspace's rows", async () => {
    const map = await getWorkspaceMap(other.scope, other.ws, { aiConfigured: true });
    expect(map.ai).toBe(true);
    // Only the fixed nodes: capture, email, agents, the inbox and the dashboard.
    expect(map.nodes.map((n) => n.id).sort()).toEqual(
      ["agents", "capture", "dashboard", "email", "inbox"].sort(),
    );
    expect(map.edges.map((e) => e.kind)).toEqual(["capture", "capture", "capture"]);
    const own = Object.values(ids);
    for (const n of map.nodes) expect(own).not.toContain(n.entityId);
  });
});
