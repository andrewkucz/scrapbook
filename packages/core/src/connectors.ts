/**
 * Connector instances (ADR 0009). Kinds:
 * - `openapi`: a spec loaded from a URL (or pasted), cached in the row, parsed into actions
 *   on demand.
 * - `webhook`: one action that POSTs JSON to a URL (n8n and other receivers).
 */
import {
  type ActionDescriptor,
  OpenApiProvider,
  OpenApiSpecError,
  WebhookProvider,
  securitySchemesOf,
} from "@scrapbook/connectors";
import type { Connector, ConnectorHealth } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import { toKey } from "@scrapbook/fields";
import { and, asc, count, eq, gte, inArray, like, ne, sql } from "drizzle-orm";

import { ConflictError, NotFoundError, ValidationError } from "./errors";
import type { WorkspaceScope } from "./scope";
import { type WeaverSiteProvider, siteCapabilityProvider } from "./sites";
import type { WeaverServer } from "./weaver";

type ConnectorRow = typeof schema.connectors.$inferSelect;
type ConnectorConfig = {
  specUrl?: string | null;
  baseUrl?: string | null;
  webhookUrl?: string | null;
  /** The Scrape Weaver OAuth app its accounts belong to, once one is linked (ADR 0039). */
  weaverAppId?: string | null;
};

/** What every connector kind's provider offers. */
export type HttpProvider = OpenApiProvider | WebhookProvider;
/** Linked websites' capabilities (ADR 0038) are actions too. */
export type AnyProvider = HttpProvider | WeaverSiteProvider;

export type IntegrationDeps = {
  /** Used to load specs and call actions; tests pass a fake. */
  fetch?: typeof fetch;
  /** Scrape Weaver: websites' capabilities, website logins and OAuth accounts. */
  weaver?: WeaverServer | null;
};

const MAX_SPEC_BYTES = 10 * 1024 * 1024;

/** Fetches an OpenAPI document (JSON). */
export async function fetchSpec(url: string, fetchImpl: typeof fetch = fetch): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new ValidationError(
      `Couldn't fetch the spec: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (!res.ok) throw new ValidationError(`Couldn't fetch the spec: HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_SPEC_BYTES) throw new ValidationError("The spec is larger than 10 MB");
  try {
    return JSON.parse(text);
  } catch {
    throw new ValidationError("The spec isn't JSON (YAML specs aren't supported yet)");
  }
}

// Parsed providers, keyed by connector id + updatedAt so edits invalidate them.
const providerCache = new Map<string, { version: number; provider: HttpProvider }>();

export function providerFor(row: ConnectorRow, deps: IntegrationDeps = {}): HttpProvider {
  const version = row.updatedAt.getTime();
  const cached = providerCache.get(row.id);
  if (cached && cached.version === version && !deps.fetch) return cached.provider;
  const config = row.config as ConnectorConfig;
  let provider: HttpProvider;
  if (row.kind === "webhook") {
    if (!config.webhookUrl) throw new ValidationError(`Connector "${row.name}" has no URL`);
    provider = new WebhookProvider({
      provider: row.provider,
      name: row.name,
      url: config.webhookUrl,
      fetch: deps.fetch,
    });
  } else {
    if (!row.spec) throw new ValidationError(`Connector "${row.name}" has no spec loaded`);
    provider = new OpenApiProvider({
      provider: row.provider,
      spec: row.spec,
      baseUrl: config.baseUrl,
      specUrl: config.specUrl,
      fetch: deps.fetch,
    });
  }
  if (!deps.fetch) providerCache.set(row.id, { version, provider });
  return provider;
}

/** The host the connector's requests go to (where an OAuth token is sent), if it has one. */
export function connectorApiHost(row: ConnectorRow): string | null {
  if (row.kind === "site") return null;
  try {
    const provider = providerFor(row);
    const base =
      provider instanceof OpenApiProvider
        ? provider.baseUrl
        : (row.config as ConnectorConfig).webhookUrl;
    return base ? new URL(base).hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** The Weaver OAuth app this connector's accounts belong to, once known. */
export function connectorWeaverApp(row: ConnectorRow): string | null {
  return (row.config as ConnectorConfig).weaverAppId ?? null;
}

function checkWebhookUrl(url: string) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("not http");
  } catch {
    throw new ValidationError("The webhook URL must be an http(s) URL", [
      { field: "webhookUrl", message: "Invalid URL" },
    ]);
  }
}

function checkSpec(provider: string, spec: unknown): Record<string, unknown> {
  try {
    new OpenApiProvider({ provider, spec: spec as Record<string, unknown> });
  } catch (e) {
    throw new ValidationError(
      e instanceof OpenApiSpecError ? e.message : `Unusable spec: ${String(e)}`,
    );
  }
  return spec as Record<string, unknown>;
}

const IDLE_HEALTH: ConnectorHealth = {
  status: "idle",
  succeeded: 0,
  failed: 0,
  pending: 0,
  lastSuccessAt: null,
  lastFailureAt: null,
  lastError: null,
  avgDurationMs: null,
};

/** Run stats per provider over the last 7 days. */
export async function healthByProvider(
  scope: WorkspaceScope,
  providers: string[],
): Promise<Map<string, ConnectorHealth>> {
  const out = new Map<string, ConnectorHealth>();
  if (providers.length === 0) return out;
  const r = schema.actionRuns;
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000);
  const rows = await scope.db
    .select({
      provider: r.provider,
      succeeded: sql<number>`count(*) filter (where ${r.status} = 'succeeded')::int`,
      failed: sql<number>`count(*) filter (where ${r.status} = 'failed')::int`,
      pending: sql<number>`count(*) filter (where ${r.status} in ('queued', 'running', 'retrying'))::int`,
      lastSuccessAt: sql<Date | null>`max(${r.finishedAt}) filter (where ${r.status} = 'succeeded')`,
      lastFailureAt: sql<Date | null>`max(${r.finishedAt}) filter (where ${r.status} = 'failed')`,
      avgDurationMs: sql<
        number | null
      >`avg(${r.durationMs}) filter (where ${r.status} = 'succeeded')::float`,
    })
    .from(r)
    .where(scope.where(r, and(inArray(r.provider, providers), gte(r.createdAt, since))))
    .groupBy(r.provider);

  // The latest finished run decides "failing"; its error is the one shown.
  const latest = await scope.db
    .selectDistinctOn([r.provider], { provider: r.provider, status: r.status, error: r.error })
    .from(r)
    .where(
      scope.where(
        r,
        and(inArray(r.provider, providers), inArray(r.status, ["succeeded", "failed"])),
      ),
    )
    .orderBy(r.provider, sql`${r.finishedAt} desc nulls last`);
  const latestBy = new Map(latest.map((l) => [l.provider, l]));
  const lastErrors = await scope.db
    .selectDistinctOn([r.provider], { provider: r.provider, error: r.error })
    .from(r)
    .where(scope.where(r, and(inArray(r.provider, providers), eq(r.status, "failed"))))
    .orderBy(r.provider, sql`${r.finishedAt} desc nulls last`);
  const errorBy = new Map(lastErrors.map((l) => [l.provider, l.error]));

  for (const row of rows) {
    const last = latestBy.get(row.provider);
    const toIso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);
    const status: ConnectorHealth["status"] =
      last?.status === "failed"
        ? "failing"
        : row.failed > 0
          ? "degraded"
          : row.succeeded > 0
            ? "ok"
            : "idle";
    out.set(row.provider, {
      status,
      succeeded: row.succeeded,
      failed: row.failed,
      pending: row.pending,
      lastSuccessAt: toIso(row.lastSuccessAt),
      lastFailureAt: toIso(row.lastFailureAt),
      lastError: errorBy.get(row.provider) ?? null,
      avgDurationMs: row.avgDurationMs === null ? null : Math.round(row.avgDurationMs),
    });
  }
  return out;
}

async function toConnectors(scope: WorkspaceScope, rows: ConnectorRow[]): Promise<Connector[]> {
  const providers = rows.map((r) => r.provider);
  const [accounts, destinations, health] = await Promise.all([
    providers.length
      ? scope.db
          .select({ provider: schema.accounts.provider, n: count() })
          .from(schema.accounts)
          .where(scope.where(schema.accounts, inArray(schema.accounts.provider, providers)))
          .groupBy(schema.accounts.provider)
      : [],
    scope.findMany(schema.destinations),
    healthByProvider(scope, providers),
  ]);
  const accountsBy = new Map(accounts.map((a) => [a.provider, a.n]));
  return rows.map((row) => {
    const config = row.config as ConnectorConfig;
    let actionCount = 0;
    let title: string | null = null;
    let version: string | null = null;
    let effectiveBaseUrl: string | null = null;
    let securitySchemes: Connector["securitySchemes"] = [];
    if (row.kind === "webhook") {
      actionCount = config.webhookUrl ? 1 : 0;
      effectiveBaseUrl = config.webhookUrl ?? null;
    } else if (row.spec) {
      try {
        const provider = providerFor(row) as OpenApiProvider;
        actionCount = provider.actionCount;
        title = provider.info.title;
        version = provider.info.version || null;
        effectiveBaseUrl = provider.baseUrl;
        securitySchemes = securitySchemesOf(row.spec);
      } catch {
        // A stored spec that no longer parses shows up with zero actions.
      }
    }
    const prefix = `${row.kind}:${row.provider}:`;
    return {
      id: row.id,
      provider: row.provider,
      kind: row.kind === "webhook" ? "webhook" : "openapi",
      name: row.name,
      webhookUrl: config.webhookUrl ?? null,
      specUrl: config.specUrl ?? null,
      baseUrl: config.baseUrl ?? null,
      effectiveBaseUrl,
      specTitle: title,
      specVersion: version,
      specLoadedAt: row.specLoadedAt?.toISOString() ?? null,
      specError: row.specError,
      actionCount,
      securitySchemes,
      accountCount: accountsBy.get(row.provider) ?? 0,
      destinationCount: destinations.filter((d) => d.actionId.startsWith(prefix)).length,
      health: health.get(row.provider) ?? IDLE_HEALTH,
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

async function requireConnector(scope: WorkspaceScope, id: string): Promise<ConnectorRow> {
  const row = await scope.findById(schema.connectors, id);
  if (!row || row.kind === "site") throw new NotFoundError("Connector not found");
  return row;
}

export async function listConnectors(scope: WorkspaceScope): Promise<Connector[]> {
  // Linked websites (ADR 0038) are connectors too, with their own pages.
  const rows = await scope.findMany(schema.connectors, {
    where: ne(schema.connectors.kind, "site"),
    orderBy: asc(schema.connectors.name),
  });
  return toConnectors(scope, rows);
}

export async function getConnector(scope: WorkspaceScope, id: string): Promise<Connector> {
  const [c] = await toConnectors(scope, [await requireConnector(scope, id)]);
  return c!;
}

type ConnectorInput = {
  name: string;
  kind?: "openapi" | "webhook";
  webhookUrl?: string | null;
  provider?: string;
  specUrl?: string | null;
  spec?: Record<string, unknown> | null;
  baseUrl?: string | null;
};

export async function createConnector(
  scope: WorkspaceScope,
  input: ConnectorInput,
  deps: IntegrationDeps = {},
): Promise<Connector> {
  const provider = input.provider ?? toKey(input.name, "connector");
  const clash = await scope.findMany(schema.connectors, {
    where: eq(schema.connectors.provider, provider),
  });
  if (clash.length) throw new ConflictError(`A connector with key "${provider}" already exists`);
  if (input.kind === "webhook") {
    if (!input.webhookUrl) throw new ValidationError("Give the webhook's URL");
    checkWebhookUrl(input.webhookUrl);
    const row = await scope.insert(schema.connectors, {
      provider,
      kind: "webhook",
      name: input.name,
      config: { webhookUrl: input.webhookUrl },
    });
    return getConnector(scope, row.id);
  }
  if (!input.spec && !input.specUrl) throw new ValidationError("Give a spec URL or paste a spec");
  const spec = checkSpec(provider, input.spec ?? (await fetchSpec(input.specUrl!, deps.fetch)));
  const row = await scope.insert(schema.connectors, {
    provider,
    kind: "openapi",
    name: input.name,
    config: { specUrl: input.specUrl ?? null, baseUrl: input.baseUrl ?? null },
    spec,
    specLoadedAt: new Date(),
  });
  return getConnector(scope, row.id);
}

export async function updateConnector(
  scope: WorkspaceScope,
  id: string,
  input: Partial<ConnectorInput>,
  deps: IntegrationDeps = {},
): Promise<Connector> {
  const row = await requireConnector(scope, id);
  const config = row.config as ConnectorConfig;
  if (row.kind === "webhook") {
    if (input.webhookUrl) checkWebhookUrl(input.webhookUrl);
    await scope.update(schema.connectors, id, {
      ...(input.name ? { name: input.name } : {}),
      config: { ...config, webhookUrl: input.webhookUrl || config.webhookUrl },
    });
    return getConnector(scope, id);
  }
  const next: ConnectorConfig = {
    ...config,
    specUrl: input.specUrl === undefined ? config.specUrl : input.specUrl,
    baseUrl: input.baseUrl === undefined ? config.baseUrl : input.baseUrl,
  };
  const specChanged = !!input.spec || (input.specUrl && input.specUrl !== config.specUrl);
  const spec = specChanged
    ? checkSpec(row.provider, input.spec ?? (await fetchSpec(next.specUrl!, deps.fetch)))
    : undefined;
  await scope.update(schema.connectors, id, {
    ...(input.name ? { name: input.name } : {}),
    config: next,
    ...(spec ? { spec, specLoadedAt: new Date(), specError: null } : {}),
  });
  return getConnector(scope, id);
}

/** Re-fetches the spec. A failure keeps the cached spec and records the error. */
export async function reloadConnector(
  scope: WorkspaceScope,
  id: string,
  deps: IntegrationDeps = {},
): Promise<Connector> {
  const row = await requireConnector(scope, id);
  if (row.kind === "webhook") throw new ValidationError("Webhook connectors have no spec");
  const { specUrl } = row.config as ConnectorConfig;
  if (!specUrl) throw new ValidationError("This connector's spec was pasted; paste a new one");
  try {
    const spec = checkSpec(row.provider, await fetchSpec(specUrl, deps.fetch));
    await scope.update(schema.connectors, id, { spec, specLoadedAt: new Date(), specError: null });
  } catch (e) {
    await scope.update(schema.connectors, id, {
      specError: e instanceof Error ? e.message : String(e),
    });
  }
  return getConnector(scope, id);
}

export async function deleteConnector(scope: WorkspaceScope, id: string): Promise<boolean> {
  const row = await requireConnector(scope, id);
  const used = await scope.findMany(schema.destinations, {
    where: like(schema.destinations.actionId, `${row.kind}:${row.provider}:%`),
  });
  if (used.length) {
    throw new ConflictError(`${used.length} destination(s) use this connector; delete them first`);
  }
  await scope.delete(schema.connectors, id);
  providerCache.delete(id);
  return true;
}

/** A connector's actions; for a linked website (ADR 0038), its active capabilities. */
export async function listConnectorActions(
  scope: WorkspaceScope,
  id: string,
  deps: IntegrationDeps = {},
): Promise<ActionDescriptor[]> {
  const row = await scope.findById(schema.connectors, id);
  if (row?.kind === "site") return (await siteCapabilityProvider(scope, row, deps.weaver)).list();
  return providerFor(await requireConnector(scope, id)).list();
}

/** Finds the connector and descriptor behind an action id (`<kind>:<provider>:<operation>`). */
export async function findAction(
  scope: WorkspaceScope,
  actionId: string,
  deps: IntegrationDeps = {},
): Promise<{
  connector: ConnectorRow;
  provider: AnyProvider;
  action: ActionDescriptor;
} | null> {
  const [kind, providerKey] = actionId.split(":");
  if (!kind || !providerKey) return null;
  const [connector] = await scope.findMany(schema.connectors, {
    where: and(eq(schema.connectors.kind, kind), eq(schema.connectors.provider, providerKey)),
  });
  if (!connector) return null;
  if (connector.kind === "site") {
    const site = await siteCapabilityProvider(scope, connector, deps.weaver);
    const action = site.get(actionId);
    return action ? { connector, provider: site, action } : null;
  }
  let provider: HttpProvider;
  try {
    provider = providerFor(connector, deps);
  } catch {
    return null; // No spec loaded, or no URL.
  }
  const action = provider.get(actionId);
  return action ? { connector, provider, action } : null;
}
