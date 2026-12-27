/**
 * Websites (ADR 0038): sites in Scrape Weaver, linked into a workspace as connectors of kind
 * `site`. Weaver keeps the sign-in definitions, the logins and their sessions, the bridge and
 * the capabilities. The hub keeps the link (`config: {weaverSiteId, slug, startUrl, domains}`),
 * the accounts that use the site's logins, and what runs the capabilities: destinations and
 * triggers (actions `site:<provider>:<key>`), importers and enrichers.
 */
import type {
  ActionContext,
  ActionDescriptor,
  ActionResult,
  HttpRequest,
} from "@scrapbook/connectors";
import type { Site, SiteCapability, SiteConnection, WeaverSites } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import { toKey } from "@scrapbook/fields";
import { and, asc, count, eq, inArray, like } from "drizzle-orm";

import { weaverConnectionOf } from "./accounts";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import type { WorkspaceScope } from "./scope";
import type { SecretBox } from "./secrets";
import {
  type Weaver,
  type WeaverCapability,
  type WeaverConnection,
  type WeaverSite,
  WEAVER_NOT_CONFIGURED,
  WeaverError,
  requireWeaver,
  viaWeaver,
} from "./weaver";

type ConnectorRow = typeof schema.connectors.$inferSelect;

/** What the hub keeps of a linked site: its Weaver id and a copy of its domains. */
export type SiteConfig = {
  weaverSiteId: string;
  slug: string;
  startUrl: string;
  domains: string[];
  /** The site's page in Scrape Weaver. */
  weaverUrl: string | null;
};

export function siteConfigOf(row: ConnectorRow): SiteConfig {
  const c = row.config as Partial<SiteConfig>;
  return {
    weaverSiteId: c.weaverSiteId ?? "",
    slug: c.slug ?? "",
    startUrl: c.startUrl ?? "",
    domains: c.domains ?? [],
    weaverUrl: c.weaverUrl ?? null,
  };
}

const configFrom = (site: WeaverSite): SiteConfig => ({
  weaverSiteId: site.id,
  slug: site.slug,
  startUrl: site.startUrl,
  domains: site.domains,
  weaverUrl: site.url,
});

export function capabilityActionId(provider: string, key: string): string {
  return `site:${provider}:${key}`;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function siteForProvider(
  scope: WorkspaceScope,
  provider: string,
): Promise<ConnectorRow | null> {
  const [row] = await scope.findMany(schema.connectors, {
    where: and(eq(schema.connectors.kind, "site"), eq(schema.connectors.provider, provider)),
  });
  return row ?? null;
}

async function requireSite(scope: WorkspaceScope, id: string): Promise<ConnectorRow> {
  const row = await scope.findById(schema.connectors, id);
  if (!row || row.kind !== "site") throw new NotFoundError("Website not found");
  return row;
}

async function accountCounts(scope: WorkspaceScope, providers: string[]) {
  if (providers.length === 0) return new Map<string, number>();
  const rows = await scope.db
    .select({ provider: schema.accounts.provider, n: count() })
    .from(schema.accounts)
    .where(scope.where(schema.accounts, inArray(schema.accounts.provider, providers)))
    .groupBy(schema.accounts.provider);
  return new Map(rows.map((r) => [r.provider, r.n]));
}

function toSite(
  row: ConnectorRow,
  accounts: number,
  live: WeaverSite | null,
  weaverError: string | null,
): Site {
  const config = live ? configFrom(live) : siteConfigOf(row);
  return {
    id: row.id,
    provider: row.provider,
    name: row.name,
    weaverSiteId: config.weaverSiteId,
    startUrl: config.startUrl,
    domains: config.domains,
    accountCount: accounts,
    weaverUrl: config.weaverUrl,
    live: live
      ? {
          signIn: live.signIn,
          capabilities: live.capabilities.length,
          degraded: live.capabilities.filter((c) => c.health === "degraded").length,
          connections: live.connections,
        }
      : null,
    weaverError,
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function linkedRows(scope: WorkspaceScope): Promise<ConnectorRow[]> {
  return scope.findMany(schema.connectors, {
    where: eq(schema.connectors.kind, "site"),
    orderBy: asc(schema.connectors.name),
  });
}

/** The workspace's linked sites as stored here, without asking Weaver (the map uses this). */
export async function listLinkedSites(scope: WorkspaceScope): Promise<Site[]> {
  const rows = await linkedRows(scope);
  const accounts = await accountCounts(
    scope,
    rows.map((r) => r.provider),
  );
  return rows.map((r) => toSite(r, accounts.get(r.provider) ?? 0, null, null));
}

/** Linked sites, with what Weaver says about each now (one call for all). */
export async function listSites(scope: WorkspaceScope, weaver: Weaver | null): Promise<Site[]> {
  const rows = await linkedRows(scope);
  if (rows.length === 0) return [];
  const accounts = await accountCounts(
    scope,
    rows.map((r) => r.provider),
  );
  let byId: Map<string, WeaverSite> | null = null;
  let error: string | null = weaver ? null : WEAVER_NOT_CONFIGURED;
  if (weaver) {
    try {
      byId = new Map((await weaver.client.sites.list()).map((s) => [s.id, s]));
    } catch (e) {
      error = `Couldn't reach Scrape Weaver: ${errorText(e)}`;
    }
  }
  return rows.map((r) => {
    const live = byId?.get(siteConfigOf(r).weaverSiteId) ?? null;
    const missing = byId && !live ? "This site isn't in Scrape Weaver any more" : null;
    return toSite(r, accounts.get(r.provider) ?? 0, live, error ?? missing);
  });
}

/** A linked site, refreshed from Weaver: a changed slug, start URL or domains are saved here. */
export async function getSite(
  scope: WorkspaceScope,
  weaver: Weaver | null,
  id: string,
): Promise<Site> {
  const row = await requireSite(scope, id);
  const accounts = (await accountCounts(scope, [row.provider])).get(row.provider) ?? 0;
  if (!weaver) return toSite(row, accounts, null, WEAVER_NOT_CONFIGURED);
  let live: WeaverSite;
  try {
    live = await weaver.client.sites.get(siteConfigOf(row).weaverSiteId);
  } catch (e) {
    const message =
      e instanceof WeaverError && e.code === "NOT_FOUND"
        ? "This site isn't in Scrape Weaver any more"
        : `Couldn't reach Scrape Weaver: ${errorText(e)}`;
    return toSite(row, accounts, null, message);
  }
  const fresh = configFrom(live);
  if (JSON.stringify(fresh) !== JSON.stringify(siteConfigOf(row))) {
    await scope.update(schema.connectors, row.id, { config: fresh });
  }
  return toSite(row, accounts, live, null);
}

/** Weaver's sites, to pick one to link, with the link in this workspace if there is one. */
export async function listWeaverSites(
  scope: WorkspaceScope,
  weaver: Weaver | null,
): Promise<WeaverSites> {
  if (!weaver) return { configured: false, url: null, sites: [] };
  const [sites, rows] = await Promise.all([
    viaWeaver(() => weaver.client.sites.list()),
    linkedRows(scope),
  ]);
  const linked = new Map(rows.map((r) => [siteConfigOf(r).weaverSiteId, r.id]));
  return {
    configured: true,
    url: weaver.url,
    sites: sites.map((s) => ({
      id: s.id,
      slug: s.slug,
      name: s.name,
      startUrl: s.startUrl,
      domains: s.domains,
      url: s.url,
      capabilities: s.capabilities.length,
      linkedId: linked.get(s.id) ?? null,
    })),
  };
}

/** Links a Weaver site (id or slug). Its key defaults to the site's slug. */
export async function linkSite(
  scope: WorkspaceScope,
  weaverConfig: Weaver | null,
  input: { weaverSite: string; provider?: string; name?: string },
): Promise<Site> {
  const weaver = requireWeaver(weaverConfig);
  const site = await viaWeaver(() => weaver.client.sites.get(input.weaverSite));
  const rows = await linkedRows(scope);
  const already = rows.find((r) => siteConfigOf(r).weaverSiteId === site.id);
  if (already) throw new ConflictError(`${site.name} is already linked as "${already.name}"`);
  const provider = input.provider ?? toKey(site.slug, "site");
  const clash = await scope.findMany(schema.connectors, {
    where: eq(schema.connectors.provider, provider),
  });
  if (clash.length) {
    throw new ConflictError(`Something in this workspace already uses the key "${provider}"`);
  }
  const row = await scope.insert(schema.connectors, {
    provider,
    kind: "site",
    name: input.name?.trim() || site.name,
    config: configFrom(site),
  });
  return toSite(row, 0, site, null);
}

/**
 * Unlinks a site and its accounts here; Weaver keeps the site and its logins. Refused while a
 * destination uses the site's actions or one of its accounts.
 */
export async function unlinkSite(scope: WorkspaceScope, id: string): Promise<boolean> {
  const row = await requireSite(scope, id);
  const destinations = await scope.findMany(schema.destinations, {
    where: like(schema.destinations.actionId, `site:${row.provider}:%`),
  });
  const accounts = await scope.findMany(schema.accounts, {
    where: eq(schema.accounts.provider, row.provider),
  });
  const accountIds = new Set(accounts.map((a) => a.id));
  const usingAccounts = accountIds.size
    ? await scope.findMany(schema.destinations, {
        where: inArray(schema.destinations.accountId, [...accountIds]),
      })
    : [];
  const used = new Set([...destinations, ...usingAccounts].map((d) => d.id)).size;
  if (used) {
    throw new ConflictError(
      `${used} destination(s) use this website or its accounts; change or delete them first`,
    );
  }
  for (const account of accounts) await scope.delete(schema.accounts, account.id);
  await scope.delete(schema.connectors, id);
  return true;
}

// ---------- Capabilities ----------

const CAPABILITY_TTL_MS = 30_000;
/** Per Weaver, per site: capabilities change rarely, and actions are looked up often. */
const capabilityCache = new WeakMap<
  Weaver,
  Map<string, { at: number; capabilities: WeaverCapability[] }>
>();

async function capabilitiesOf(
  weaver: Weaver,
  weaverSiteId: string,
  opts: { fresh?: boolean } = {},
): Promise<WeaverCapability[]> {
  let cache = capabilityCache.get(weaver);
  if (!cache) capabilityCache.set(weaver, (cache = new Map()));
  const hit = cache.get(weaverSiteId);
  if (hit && !opts.fresh && Date.now() - hit.at < CAPABILITY_TTL_MS) return hit.capabilities;
  const capabilities = await viaWeaver(() => weaver.client.capabilities.list(weaverSiteId));
  cache.set(weaverSiteId, { at: Date.now(), capabilities });
  return capabilities;
}

function toCapability(provider: string, c: WeaverCapability): SiteCapability {
  return {
    actionId: capabilityActionId(provider, c.key),
    key: c.key,
    name: c.name,
    description: c.description,
    effect: c.effect,
    kind: c.kind,
    input: c.input,
    output: c.output,
    version: c.version,
    health: c.health,
    healthError: c.healthError,
  };
}

/** A site's active capabilities, fresh from Weaver. */
export async function siteCapabilities(
  scope: WorkspaceScope,
  weaver: Weaver | null,
  id: string,
): Promise<SiteCapability[]> {
  const row = await requireSite(scope, id);
  const capabilities = await capabilitiesOf(requireWeaver(weaver), siteConfigOf(row).weaverSiteId, {
    fresh: true,
  });
  return capabilities.map((c) => toCapability(row.provider, c));
}

/**
 * Checks that a site has active capabilities with these keys, all `read` ones: what importers
 * and enrichers may run. Throws a `ValidationError` naming the field otherwise.
 */
export async function checkReadCapabilities(
  scope: WorkspaceScope,
  weaver: Weaver | null | undefined,
  provider: string,
  calls: { key: string; field: string; use: string }[],
): Promise<void> {
  const site = await siteForProvider(scope, provider);
  if (!site) {
    throw new ValidationError(`No linked website uses the key "${provider}"`, [
      { field: calls[0]?.field ?? null, message: "Not found" },
    ]);
  }
  const capabilities = await capabilitiesOf(requireWeaver(weaver), siteConfigOf(site).weaverSiteId);
  for (const call of calls) {
    const found = capabilities.find((c) => c.key === call.key);
    if (!found) {
      throw new ValidationError(`${site.name} has no active capability "${call.key}"`, [
        { field: call.field, message: "Test and activate it in Scrape Weaver first" },
      ]);
    }
    if (found.effect !== "read") {
      throw new ValidationError(
        `"${found.name}" changes data; ${call.use} only run read capabilities`,
        [{ field: call.field, message: "Not a read capability" }],
      );
    }
  }
}

// ---------- Connections ----------

function toConnection(
  c: WeaverConnection,
  account: { id: string; label: string } | null,
): SiteConnection {
  return {
    id: c.id,
    label: c.label,
    status: c.status,
    statusDetail: c.statusDetail,
    hint: c.hint,
    session: c.session,
    url: c.url,
    accountId: account?.id ?? null,
    accountLabel: account?.label ?? null,
  };
}

async function linkedAccounts(scope: WorkspaceScope, box: SecretBox, provider: string) {
  const rows = await scope.findMany(schema.accounts, {
    where: eq(schema.accounts.provider, provider),
  });
  const byConnection = new Map<string, { id: string; label: string }>();
  for (const row of rows) {
    const linked = await weaverConnectionOf(scope, box, row.id).catch(() => null);
    if (linked) byConnection.set(linked.credential.connectionId, { id: row.id, label: row.label });
  }
  return byConnection;
}

/** The site's logins in Weaver, with the account each is linked as here. */
export async function siteConnections(
  scope: WorkspaceScope,
  box: SecretBox,
  weaverConfig: Weaver | null,
  id: string,
): Promise<SiteConnection[]> {
  const weaver = requireWeaver(weaverConfig);
  const row = await requireSite(scope, id);
  const [connections, accounts] = await Promise.all([
    viaWeaver(() => weaver.client.connections.list({ site: siteConfigOf(row).weaverSiteId })),
    linkedAccounts(scope, box, row.provider),
  ]);
  return connections.map((c) => toConnection(c, accounts.get(c.id) ?? null));
}

/** One of the site's logins; a login of another site is "not found" here. */
async function siteConnection(weaver: Weaver, row: ConnectorRow, connectionId: string) {
  const connection = await viaWeaver(() => weaver.client.connections.get(connectionId));
  if (connection.site?.id !== siteConfigOf(row).weaverSiteId) {
    throw new NotFoundError("Login not found");
  }
  return connection;
}

/** Starts a sign-in in the owner's bridge; the person follows it on Weaver's page. */
export async function signInSiteConnection(
  scope: WorkspaceScope,
  weaverConfig: Weaver | null,
  input: { id: string; connectionId: string; mode?: "auto" | "manual" },
): Promise<{ url: string; status: string; waitingFor: string | null }> {
  const weaver = requireWeaver(weaverConfig);
  const row = await requireSite(scope, input.id);
  await siteConnection(weaver, row, input.connectionId);
  const started = await viaWeaver(() =>
    weaver.client.connections.signIn(input.connectionId, input.mode ? { mode: input.mode } : {}),
  );
  return { url: started.url, status: started.run.status, waitingFor: started.run.waitingFor };
}

/** Checks a login's session now. */
export async function checkSiteConnection(
  scope: WorkspaceScope,
  box: SecretBox,
  weaverConfig: Weaver | null,
  input: { id: string; connectionId: string },
): Promise<SiteConnection> {
  const weaver = requireWeaver(weaverConfig);
  const row = await requireSite(scope, input.id);
  await siteConnection(weaver, row, input.connectionId);
  const checked = await viaWeaver(() => weaver.client.connections.check(input.connectionId));
  const accounts = await linkedAccounts(scope, box, row.provider);
  return toConnection(checked, accounts.get(checked.id) ?? null);
}

// ---------- The site's ActionProvider ----------

function descriptorFor(provider: string, c: WeaverCapability): ActionDescriptor {
  return {
    id: capabilityActionId(provider, c.key),
    kind: "site",
    provider,
    title: c.name,
    ...(c.description ? { description: c.description } : {}),
    input: c.input,
    output: c.output,
    effect: c.effect,
    tags: [c.kind],
  };
}

/** A Weaver failure as an action result: Weaver says whether trying again may work. */
function failure(e: unknown): Extract<ActionResult, { ok: false }> {
  if (e instanceof WeaverError) {
    return {
      ok: false,
      error: e.message,
      retryable: e.retryable,
      ...(e.upstreamStatus ? { status: e.upstreamStatus } : {}),
    };
  }
  return { ok: false, error: errorText(e), retryable: false };
}

/**
 * A linked site's active capabilities as an `ActionProvider` (ADR 0009): destinations,
 * triggers, the run log and connector health use them like any other action. Each run happens
 * in Scrape Weaver, as the account's login.
 */
export class WeaverSiteProvider {
  readonly kind = "site" as const;
  private readonly byId: Map<string, WeaverCapability>;

  constructor(
    readonly site: ConnectorRow,
    capabilities: WeaverCapability[],
    private readonly weaver: Weaver,
  ) {
    this.byId = new Map(capabilities.map((c) => [capabilityActionId(site.provider, c.key), c]));
  }

  async list(): Promise<ActionDescriptor[]> {
    return [...this.byId.values()].map((c) => descriptorFor(this.site.provider, c));
  }

  get(actionId: string): ActionDescriptor | undefined {
    const c = this.byId.get(actionId);
    return c ? descriptorFor(this.site.provider, c) : undefined;
  }

  /** There's no request to copy: Weaver runs the capability, with its own definition. */
  async buildRequest(
    _actionId: string,
    _input: unknown,
    _credential: unknown,
  ): Promise<{ ok: true; request: HttpRequest } | { ok: false; error: string }> {
    return {
      ok: false,
      error: "Website capabilities run in Scrape Weaver; copy the request from its page there",
    };
  }

  async invoke(actionId: string, input: unknown, ctx: ActionContext): Promise<ActionResult> {
    const c = this.byId.get(actionId);
    if (!c) return { ok: false, error: `Unknown action ${actionId}`, retryable: false };
    if (ctx.credential.type !== "session") {
      return {
        ok: false,
        error: `Pick one of ${this.site.name}'s logins as the account`,
        retryable: false,
      };
    }
    const connection = ctx.credential.connectionId;
    ctx.log(`Scrape Weaver · ${this.site.name} · ${c.key}`);
    try {
      const run = await this.weaver.client.capabilities.run(
        siteConfigOf(this.site).weaverSiteId,
        c.key,
        { connection, input: (input ?? {}) as Record<string, unknown> },
      );
      ctx.log(`→ done in ${run.durationMs} ms${run.status ? ` (${run.status})` : ""}`);
      const out = run.output as { id?: unknown; url?: unknown } | null;
      const id = out && typeof out === "object" && !Array.isArray(out) ? out.id : undefined;
      return {
        ok: true,
        output: run.output,
        ...(typeof id === "string" || typeof id === "number"
          ? { ref: { id: String(id), ...(typeof out!.url === "string" ? { url: out!.url } : {}) } }
          : {}),
      };
    } catch (e) {
      return failure(e);
    }
  }
}

export async function siteCapabilityProvider(
  site: ConnectorRow,
  weaverConfig: Weaver | null | undefined,
): Promise<WeaverSiteProvider> {
  const weaver = requireWeaver(weaverConfig);
  return new WeaverSiteProvider(
    site,
    await capabilitiesOf(weaver, siteConfigOf(site).weaverSiteId),
    weaver,
  );
}

// ---------- Direct use (importers, enrichers) ----------

/**
 * Runs a linked site's active capability by key as the account's login and returns its output;
 * failures throw a `ValidationError` saying why.
 */
export async function runSiteCapability(
  scope: WorkspaceScope,
  input: {
    provider: string;
    key: string;
    accountId?: string | null;
    input: unknown;
    effects?: string[];
  },
  deps: { box: SecretBox; weaver?: Weaver | null },
): Promise<unknown> {
  const site = await siteForProvider(scope, input.provider);
  if (!site) throw new ValidationError(`No linked website uses the key "${input.provider}"`);
  const weaver = requireWeaver(deps.weaver);
  const found = (await capabilitiesOf(weaver, siteConfigOf(site).weaverSiteId)).find(
    (c) => c.key === input.key,
  );
  if (!found) {
    throw new ValidationError(
      `${site.name} has no active capability "${input.key}"; test and activate one in Scrape Weaver`,
    );
  }
  if (input.effects && !input.effects.includes(found.effect)) {
    throw new ValidationError(
      `"${found.name}" is a ${found.effect} capability; only ${input.effects.join(" or ")} ones can be used here`,
    );
  }
  if (!input.accountId)
    throw new ValidationError(`Pick one of ${site.name}'s logins as the account`);
  const { row, credential } = await weaverConnectionOf(scope, deps.box, input.accountId);
  if (row.provider !== site.provider || credential.kind !== "site") {
    throw new ValidationError(`Account "${row.label}" isn't a ${site.name} login`);
  }
  try {
    const run = await weaver.client.capabilities.run(siteConfigOf(site).weaverSiteId, found.key, {
      connection: credential.connectionId,
      input: (input.input ?? {}) as Record<string, unknown>,
    });
    return run.output;
  } catch (e) {
    throw new ValidationError(`${site.name} · ${found.name}: ${errorText(e)}`);
  }
}
