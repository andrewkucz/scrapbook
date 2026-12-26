/**
 * The workspace map (ADR 0037): every source, rule, route, type, automation, destination and
 * connection as nodes, and the relationships the rows already hold as edges. A read model
 * only; the web app edits edges through the ordinary procedures (routes, rules, triggers).
 */
import type { MapEdge, MapEdgeKind, MapHealth, MapNode, WorkspaceMap } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import { count, gte, inArray, sql } from "drizzle-orm";

import { listAgentTokens } from "./agents";
import { listConnectors } from "./connectors";
import { listTiles } from "./dashboard";
import { listDestinations } from "./destinations";
import { listDigests } from "./digests";
import { listEnrichers } from "./enrichers";
import { listExporters } from "./exporters";
import { listImporters } from "./importers";
import { listRoutes } from "./routes";
import { listRules } from "./rules";
import type { WorkspaceScope } from "./scope";
import { listSites } from "./sites";
import { listTriggers } from "./triggers";
import { listTypes } from "./types";
import type { Workspace } from "./workspaces";

/** Captures counted per source over this window. */
const CAPTURE_DAYS = 30;

type NodeInput = Pick<MapNode, "id" | "kind" | "lane" | "label"> & Partial<MapNode>;

function node(n: NodeInput): MapNode {
  return {
    entityId: null,
    detail: null,
    icon: null,
    parentId: null,
    isGroup: false,
    enabled: true,
    health: null,
    problem: null,
    facts: [],
    lastActivityAt: null,
    ...n,
  };
}

/** Node ids: one namespace per kind, so a row's id never clashes with another kind's. */
export const mapNodeId = {
  importer: (id: string) => `importer:${id}`,
  rule: (id: string) => `rule:${id}`,
  route: (id: string) => `route:${id}`,
  type: (id: string) => `type:${id}`,
  enricher: (id: string) => `enricher:${id}`,
  trigger: (id: string) => `trigger:${id}`,
  digest: (id: string) => `digest:${id}`,
  exporter: (id: string) => `exporter:${id}`,
  destination: (id: string) => `destination:${id}`,
  /** Connectors, sites and account-only services share the provider key namespace. */
  connection: (provider: string) => `connect:${provider}`,
};

function runHealth(status: string | null | undefined): MapHealth {
  if (!status) return "idle";
  if (status === "failed") return "failing";
  if (status === "retrying") return "degraded";
  return "ok";
}

/** The latest of some ISO timestamps. */
const latest = (...dates: (string | null | undefined)[]): string | null =>
  dates.filter((d): d is string => !!d).reduce<string | null>((a, b) => (a && a > b ? a : b), null);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export async function getWorkspaceMap(
  scope: WorkspaceScope,
  workspace: Workspace,
  opts: { aiConfigured: boolean },
): Promise<WorkspaceMap> {
  const since = new Date(Date.now() - CAPTURE_DAYS * 86_400_000);
  const i = schema.inboxItems;
  const kindExpr = sql<string>`coalesce(${i.source}->>'kind', 'api')`;
  const [
    types,
    routes,
    rules,
    destinations,
    triggers,
    digests,
    tiles,
    importers,
    exporters,
    enrichers,
    connectors,
    sites,
    accounts,
    agentTokens,
    captures,
    statuses,
  ] = await Promise.all([
    listTypes(scope, workspace),
    listRoutes(scope),
    listRules(scope),
    listDestinations(scope),
    listTriggers(scope),
    listDigests(scope),
    listTiles(scope),
    listImporters(scope),
    listExporters(scope),
    listEnrichers(scope),
    listConnectors(scope),
    listSites(scope),
    scope.findMany(schema.accounts),
    listAgentTokens(scope),
    scope.db
      .select({ kind: kindExpr, n: count(), last: sql<string>`max(${i.createdAt})` })
      .from(i)
      .where(scope.where(i, gte(i.createdAt, since)))
      .groupBy(kindExpr),
    scope.db
      .select({ status: i.status, n: count() })
      .from(i)
      .where(scope.where(i, inArray(i.status, ["new", "classified", "triage", "failed"])))
      .groupBy(i.status),
  ]);

  const digestRunIds = digests.flatMap((d) => (d.lastRunId ? [d.lastRunId] : []));
  const digestRuns = digestRunIds.length
    ? await scope.findMany(schema.actionRuns, {
        where: inArray(schema.actionRuns.id, digestRunIds),
      })
    : [];

  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  const ids = new Set<string>();
  const add = (n: MapNode) => {
    ids.add(n.id);
    nodes.push(n);
  };
  const link = (
    kind: MapEdgeKind,
    source: string,
    target: string,
    extra: { narrow?: boolean; label?: string | null } = {},
  ) => {
    // Rows can point at things that are gone (a deleted type); those edges are left out.
    if (!ids.has(source) || !ids.has(target)) return;
    const id = `${kind}:${source}->${target}`;
    if (edges.some((e) => e.id === id)) return;
    edges.push({ id, kind, source, target, narrow: false, label: null, ...extra });
  };

  // ---------- Connections (first, so other nodes can link to them) ----------

  const accountsByProvider = new Map<string, typeof accounts>();
  for (const a of accounts) {
    accountsByProvider.set(a.provider, [...(accountsByProvider.get(a.provider) ?? []), a]);
  }
  const accountFacts = (provider: string) => {
    const list = accountsByProvider.get(provider) ?? [];
    return list.length ? [{ label: "Accounts", value: list.map((a) => a.label).join(", ") }] : [];
  };
  for (const c of connectors) {
    const h = c.health;
    add(
      node({
        id: mapNodeId.connection(c.provider),
        kind: "connector",
        lane: "connect",
        entityId: c.id,
        label: c.name,
        detail: c.kind === "webhook" ? "Webhook" : (c.specTitle ?? "OpenAPI"),
        health: h.status,
        problem:
          c.specError ??
          (h.status === "failing" || h.status === "degraded" ? (h.lastError ?? null) : null),
        facts: [
          { label: "Sent (7 d)", value: h.succeeded },
          { label: "Failed (7 d)", value: h.failed },
          ...(h.pending ? [{ label: "Pending", value: h.pending }] : []),
          ...(c.kind === "openapi" ? [{ label: "Actions", value: c.actionCount }] : []),
          ...accountFacts(c.provider),
        ],
        lastActivityAt: latest(h.lastSuccessAt, h.lastFailureAt) ?? c.specLoadedAt,
      }),
    );
  }
  for (const s of sites) {
    const health: MapHealth =
      s.accountCount === 0
        ? "idle"
        : s.sessions.error > 0
          ? "failing"
          : s.sessions.expired > 0 ||
              s.sessions.authenticated < s.accountCount ||
              s.capabilities.degraded > 0
            ? "degraded"
            : "ok";
    add(
      node({
        id: mapNodeId.connection(s.provider),
        kind: "site",
        lane: "connect",
        entityId: s.id,
        label: s.name,
        detail: s.domains.join(", "),
        health,
        problem:
          s.sessions.error > 0
            ? plural(s.sessions.error, "session") + " failed to sign in"
            : s.sessions.expired > 0
              ? plural(s.sessions.expired, "session") + " expired"
              : s.capabilities.degraded > 0
                ? `${plural(s.capabilities.degraded, "capability", "capabilities")} stopped working the way they did`
                : !s.activeVersion
                  ? "No active sign-in definition"
                  : null,
        facts: [
          { label: "Login accounts", value: s.accountCount },
          { label: "Signed in", value: s.sessions.authenticated },
          {
            label: "Sign-in version",
            value: s.activeVersion ? `v${s.activeVersion.version}` : "—",
          },
          { label: "Capabilities", value: s.capabilities.active },
        ],
        lastActivityAt: s.lastRun?.finishedAt ?? s.lastRun?.createdAt ?? null,
      }),
    );
  }
  /** A provider only accounts (and enrichers, importers) name, e.g. a search API key. */
  const ensureService = (provider: string) => {
    const id = mapNodeId.connection(provider);
    if (ids.has(id)) return id;
    const list = accountsByProvider.get(provider) ?? [];
    add(
      node({
        id,
        kind: "service",
        lane: "connect",
        label: provider,
        detail: list.length ? plural(list.length, "account") : "No account",
        facts: accountFacts(provider),
      }),
    );
    return id;
  };
  const accountById = new Map(accounts.map((a) => [a.id, a]));

  // ---------- In ----------

  const capturedBy = (...kinds: string[]) =>
    captures
      .filter((c) => kinds.includes(c.kind))
      .reduce(
        (acc, c) => ({
          n: acc.n + Number(c.n),
          last: !acc.last || (c.last && c.last > acc.last) ? c.last : acc.last,
        }),
        { n: 0, last: null as string | null },
      );
  const iso = (d: string | null) => (d ? new Date(d).toISOString() : null);
  const knownKinds = ["email", "agent"];
  const direct = captures.filter((c) => !knownKinds.includes(c.kind));
  const directTotal = capturedBy(...direct.map((c) => c.kind));
  add(
    node({
      id: "capture",
      kind: "capture",
      lane: "in",
      label: "Share, paste & API",
      detail: "iOS share sheet, pasting on the web, POST /api/v1/inbox",
      facts: [
        { label: `Captured (${CAPTURE_DAYS} d)`, value: directTotal.n },
        ...direct
          .toSorted((a, b) => Number(b.n) - Number(a.n))
          .map((c) => ({ label: c.kind, value: Number(c.n) })),
      ],
      lastActivityAt: iso(directTotal.last),
    }),
  );
  const email = capturedBy("email");
  add(
    node({
      id: "email",
      kind: "email",
      lane: "in",
      label: "Email",
      detail: "Mail relayed to POST /api/v1/inbox/email",
      facts: [
        { label: `Captured (${CAPTURE_DAYS} d)`, value: email.n },
        {
          label: "Allowed senders",
          value: workspace.settings.emailAllowedSenders?.length
            ? workspace.settings.emailAllowedSenders.join(", ")
            : "anyone",
        },
      ],
      lastActivityAt: iso(email.last),
    }),
  );
  const proposals = capturedBy("agent");
  add(
    node({
      id: "agents",
      kind: "agents",
      lane: "in",
      label: "Agents (MCP)",
      detail: agentTokens.length ? plural(agentTokens.length, "token") : "No agent tokens",
      enabled: agentTokens.length > 0,
      facts: [
        { label: "Tokens", value: agentTokens.length },
        { label: "Can propose", value: agentTokens.filter((t) => t.canPropose).length },
        { label: `Proposals (${CAPTURE_DAYS} d)`, value: proposals.n },
      ],
      lastActivityAt: latest(iso(proposals.last), ...agentTokens.map((t) => t.lastUsedAt)),
    }),
  );

  // ---------- Sort ----------

  const status = (k: string) => Number(statuses.find((s) => s.status === k)?.n ?? 0);
  const failedItems = status("failed");
  add(
    node({
      id: "inbox",
      kind: "inbox",
      lane: "sort",
      label: "Inbox",
      detail:
        opts.aiConfigured && workspace.settings.aiEnabled !== false
          ? "Rules, then the classifier, then triage"
          : "Rules, then triage (AI off)",
      health: failedItems > 0 ? "degraded" : null,
      problem: failedItems > 0 ? `${plural(failedItems, "item")} failed to apply` : null,
      facts: [
        { label: "In triage", value: status("triage") },
        { label: "Processing", value: status("new") + status("classified") },
        { label: "Failed", value: failedItems },
      ],
    }),
  );
  for (const c of ["capture", "email", "agents"]) link("capture", c, "inbox");

  for (const r of rules) {
    add(
      node({
        id: mapNodeId.rule(r.id),
        kind: "rule",
        lane: "sort",
        entityId: r.id,
        label: r.name,
        detail: r.condition,
        enabled: r.enabled,
        facts: [
          { label: "Hits (30 d)", value: r.hits },
          { label: "Priority", value: r.priority },
          { label: "Outcome", value: r.outcome.kind === "route" ? "pick a route" : "narrow" },
        ],
      }),
    );
  }

  // ---------- Routes ----------

  for (const r of routes) {
    add(
      node({
        id: mapNodeId.route(r.id),
        kind: "route",
        lane: "route",
        entityId: r.id,
        label: r.label,
        detail: r.path.length > 1 ? r.path.slice(0, -1).join(" › ") : null,
        parentId: r.parentId ? mapNodeId.route(r.parentId) : null,
        isGroup: r.isGroup,
        problem:
          !r.isGroup && !r.typeId && !r.destinationId
            ? "No target: items are saved as untyped records"
            : null,
        facts: r.isGroup
          ? []
          : [
              { label: "Creates", value: r.typeName ?? "—" },
              { label: "Sends to", value: r.destinationName ?? "—" },
              ...(r.autoApplyThreshold !== null
                ? [{ label: "Auto-apply at", value: r.autoApplyThreshold }]
                : []),
            ],
      }),
    );
  }
  for (const r of rules) {
    if (r.outcome.kind === "route") {
      link("rule-route", mapNodeId.rule(r.id), mapNodeId.route(r.outcome.routeId));
    } else {
      for (const routeId of r.outcome.routeIds) {
        link("rule-route", mapNodeId.rule(r.id), mapNodeId.route(routeId), { narrow: true });
      }
    }
    link("inbox-rule", "inbox", mapNodeId.rule(r.id));
  }

  // ---------- Store ----------

  for (const t of types) {
    add(
      node({
        id: mapNodeId.type(t.id),
        kind: "type",
        lane: "store",
        entityId: t.id,
        label: t.name,
        icon: t.icon,
        detail: plural(t.fields.length, "field"),
        problem:
          t.invalidCount > 0
            ? `${plural(t.invalidCount, "record")} ${t.invalidCount === 1 ? "needs" : "need"} fixing`
            : null,
        health: t.invalidCount > 0 ? "degraded" : null,
        facts: [
          { label: "Records", value: t.recordCount },
          { label: "Needs fixing", value: t.invalidCount },
        ],
      }),
    );
  }
  for (const r of routes) {
    if (r.typeId) link("route-type", mapNodeId.route(r.id), mapNodeId.type(r.typeId));
  }
  for (const e of enrichers) {
    add(
      node({
        id: mapNodeId.enricher(e.id),
        kind: "enricher",
        lane: "store",
        entityId: e.id,
        label: e.name,
        detail: e.kind === "scrapeloom" ? "ScrapeLoom" : e.provider,
        parentId: mapNodeId.type(e.typeId),
        enabled: e.auto !== "off",
        facts: [
          { label: "On capture", value: e.auto === "off" ? "by hand" : e.auto },
          { label: "Overwrites", value: e.overwrite ? "yes" : "empty fields only" },
        ],
      }),
    );
    link("enricher-type", mapNodeId.enricher(e.id), mapNodeId.type(e.typeId));
    if (e.kind === "http") {
      const provider = e.accountId
        ? (accountById.get(e.accountId)?.provider ?? e.provider)
        : e.provider;
      link("uses", mapNodeId.enricher(e.id), ensureService(provider), {
        label: e.accountId ? (accountById.get(e.accountId)?.label ?? null) : null,
      });
    }
  }

  for (const im of importers) {
    const run = im.lastRun;
    add(
      node({
        id: mapNodeId.importer(im.id),
        kind: "importer",
        lane: "in",
        entityId: im.id,
        label: im.name,
        detail:
          im.format === "api" || im.format === "site"
            ? `${im.format === "api" ? "API" : `Website · ${im.source?.capability ?? ""}`}${im.schedule !== "off" ? ` · ${im.schedule}` : ""}`
            : im.format.toUpperCase(),
        health: !run
          ? "idle"
          : run.status === "failed"
            ? "failing"
            : run.failed > 0
              ? "degraded"
              : "ok",
        problem:
          run?.status === "failed"
            ? (run.error ?? "The last run failed")
            : run && run.failed > 0
              ? `${plural(run.failed, "row")} failed in the last run`
              : null,
        facts: run
          ? [
              { label: "Last run", value: run.status },
              { label: "Created", value: run.created },
              { label: "Updated", value: run.updated },
              { label: "Failed", value: run.failed },
            ]
          : [{ label: "Last run", value: "never" }],
        lastActivityAt: run?.finishedAt ?? run?.createdAt ?? null,
      }),
    );
    link("importer-type", mapNodeId.importer(im.id), mapNodeId.type(im.typeId));
    const account = im.accountId ? accountById.get(im.accountId) : undefined;
    if (account) {
      link("uses", mapNodeId.importer(im.id), ensureService(account.provider), {
        label: account.label,
      });
    }
  }

  // ---------- Send ----------

  for (const d of destinations) {
    const connection = mapNodeId.connection(d.provider);
    add(
      node({
        id: mapNodeId.destination(d.id),
        kind: "destination",
        lane: "send",
        entityId: d.id,
        label: d.name,
        detail: d.action?.title ?? "Action missing",
        health: d.action ? runHealth(d.lastRun?.status) : "failing",
        problem: !d.action
          ? "Its connector or action is gone"
          : d.lastRun?.status === "failed"
            ? "The last send failed"
            : null,
        facts: [
          { label: "Account", value: d.accountLabel ?? "none" },
          { label: "Needs approval", value: d.requireApproval ? "yes" : "no" },
          ...(d.lastRun ? [{ label: "Last send", value: d.lastRun.status }] : []),
        ],
        lastActivityAt: d.lastRun?.createdAt ?? null,
      }),
    );
    if (!ids.has(connection) && d.provider) ensureService(d.provider);
    link("uses", mapNodeId.destination(d.id), connection, { label: d.accountLabel });
  }
  for (const r of routes) {
    if (r.destinationId) {
      link("route-destination", mapNodeId.route(r.id), mapNodeId.destination(r.destinationId));
    }
  }

  // ---------- Out ----------

  for (const t of triggers) {
    add(
      node({
        id: mapNodeId.trigger(t.id),
        kind: "trigger",
        lane: "out",
        entityId: t.id,
        label: t.name,
        detail: t.condition,
        enabled: t.enabled,
        facts: [
          { label: "Fires (30 d)", value: t.fires },
          { label: "When", value: t.condition },
        ],
        lastActivityAt: t.lastFiredAt,
      }),
    );
    link("type-trigger", mapNodeId.type(t.typeId), mapNodeId.trigger(t.id));
    link("trigger-destination", mapNodeId.trigger(t.id), mapNodeId.destination(t.destinationId));
  }

  const tileTypes = (tileIds: string[]) => {
    const picked = tileIds.length ? tiles.filter((t) => tileIds.includes(t.id)) : tiles;
    return [...new Set(picked.flatMap((t) => (t.config.typeId ? [t.config.typeId] : [])))];
  };
  for (const d of digests) {
    const run = digestRuns.find((r) => r.id === d.lastRunId);
    add(
      node({
        id: mapNodeId.digest(d.id),
        kind: "digest",
        lane: "out",
        entityId: d.id,
        label: d.name,
        detail: d.schedule === "weekly" ? "Weekly" : "Daily",
        enabled: d.enabled,
        health: d.enabled ? runHealth(run?.status) : null,
        problem: run?.status === "failed" ? (run.error ?? "The last send failed") : null,
        facts: [
          { label: "Tiles", value: d.tileIds.length || "all" },
          { label: "Hour", value: `${String(d.hour).padStart(2, "0")}:00 ${d.timeZone}` },
        ],
        lastActivityAt: d.lastSentAt,
      }),
    );
    link("digest-destination", mapNodeId.digest(d.id), mapNodeId.destination(d.destinationId));
    for (const typeId of tileTypes(d.tileIds)) {
      link("type-tile", mapNodeId.type(typeId), mapNodeId.digest(d.id));
    }
  }

  for (const x of exporters) {
    add(
      node({
        id: mapNodeId.exporter(x.id),
        kind: "exporter",
        lane: "out",
        entityId: x.id,
        label: x.name,
        detail: `${x.format.toUpperCase()} file`,
        facts: [{ label: "Filter", value: x.filter ?? "every record" }],
      }),
    );
    link("type-exporter", mapNodeId.type(x.typeId), mapNodeId.exporter(x.id));
  }

  add(
    node({
      id: "dashboard",
      kind: "dashboard",
      lane: "out",
      label: "Dashboard",
      detail: tiles.length ? plural(tiles.length, "tile") : "No tiles yet",
      facts: [{ label: "Tiles", value: tiles.length }],
    }),
  );
  for (const typeId of tileTypes([])) link("type-tile", mapNodeId.type(typeId), "dashboard");

  return { nodes, edges, ai: opts.aiConfigured && workspace.settings.aiEnabled !== false };
}
