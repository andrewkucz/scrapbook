/**
 * An in-memory Scrape Weaver for tests: the parts of `/api/v1` the hub uses, behind a fake
 * `fetch`, so the real `@scrapeloom/client` is exercised without a server. Not exported from
 * the package.
 */
import type { Capability, Connection, OAuthApp, ProxyRequest, Site } from "@scrapeloom/client";

import { type Weaver, createWeaver } from "./weaver";

const now = "2026-12-26T00:00:00.000Z";

export function fakeSite(over: Partial<Site> & { id: string; slug: string }): Site {
  return {
    name: over.slug,
    startUrl: `https://${over.slug}.example.com/`,
    domains: [`${over.slug}.example.com`],
    signIn: { version: 1, strategy: "form" },
    capabilities: [],
    connections: { total: 0, ready: 0, expired: 0 },
    url: `https://weaver.test/sites/${over.id}`,
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

export function fakeCapability(over: Partial<Capability> & { key: string }): Capability {
  return {
    name: over.key,
    description: null,
    effect: "read",
    kind: "http",
    input: { type: "object" },
    output: {},
    version: 1,
    health: "ok",
    healthError: null,
    ...over,
  };
}

export function fakeConnection(over: Partial<Connection> & { id: string }): Connection {
  return {
    kind: "site",
    label: over.id,
    site: null,
    app: null,
    status: "ready",
    statusDetail: null,
    hint: "ann@example.com · password saved",
    scopes: [],
    expiresAt: null,
    session: null,
    domains: [],
    url: `https://weaver.test/connections/${over.id}`,
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

type Call = { method: string; path: string; body: unknown };

export class FakeWeaver {
  readonly sites = new Map<string, Site>();
  readonly connections = new Map<string, Connection>();
  readonly apps = new Map<string, OAuthApp>();
  readonly calls: Call[] = [];
  /** Capability runs: return the output, or throw `{code, message, status}` to fail. */
  run: (site: Site, key: string, body: { connection: string; input?: unknown }) => unknown = () =>
    null;
  /** Proxied requests: the response the site gives. */
  proxy: (connection: Connection, request: ProxyRequest) => { status: number; body: string } =
    () => ({ status: 200, body: "{}" });
  tokens = 0;
  readonly weaver: Weaver;

  constructor() {
    this.weaver = createWeaver({
      url: "https://weaver.test",
      token: "swk_test",
      fetch: (input, init) => this.handle(input, init),
    })!;
  }

  addSite(site: Site): Site {
    this.sites.set(site.id, site);
    return site;
  }

  addConnection(connection: Connection): Connection {
    this.connections.set(connection.id, connection);
    return connection;
  }

  private site(ref: string): Site | undefined {
    return this.sites.get(ref) ?? [...this.sites.values()].find((s) => s.slug === ref);
  }

  private app(ref: string): OAuthApp | undefined {
    return this.apps.get(ref) ?? [...this.apps.values()].find((a) => a.slug === ref);
  }

  private async handle(input: string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(input);
    const path = url.pathname.replace(/^\/api\/v1/, "");
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    this.calls.push({ method, path, body });
    const error = (status: number, code: string, message: string) =>
      Response.json({ error: { code, message } }, { status });
    const parts = path.split("/").filter(Boolean).map(decodeURIComponent);

    if (parts[0] === "sites") {
      if (parts.length === 1) return Response.json({ sites: [...this.sites.values()] });
      const site = this.site(parts[1]!);
      if (!site) return error(404, "NOT_FOUND", "Site not found");
      if (parts.length === 2) return Response.json(site);
      if (parts[2] === "capabilities" && parts.length === 3) {
        return Response.json({ capabilities: site.capabilities });
      }
      if (parts[2] === "capabilities" && parts[4] === "run") {
        const run = body as { connection: string; input?: unknown };
        const connection = this.connections.get(run.connection);
        if (!connection || connection.site?.id !== site.id) {
          return error(404, "NOT_FOUND", "Connection not found");
        }
        try {
          const output = this.run(site, parts[3]!, run);
          return Response.json({ output, status: 200, version: 1, durationMs: 5 });
        } catch (e) {
          const f = e as { code?: string; message: string; status?: number };
          return Response.json(
            {
              error: { code: f.code ?? "CAPABILITY_FAILED", message: f.message, status: f.status },
            },
            { status: f.code === "SIGN_IN_REQUIRED" ? 409 : 422 },
          );
        }
      }
    }

    if (parts[0] === "connections") {
      if (parts.length === 1) {
        const site = url.searchParams.get("site");
        const list = [...this.connections.values()].filter(
          (c) => !site || c.site?.id === site || c.site?.slug === site,
        );
        return Response.json({ connections: list });
      }
      const connection = this.connections.get(parts[1]!);
      if (!connection) return error(404, "NOT_FOUND", "Connection not found");
      if (parts.length === 2) return Response.json(connection);
      if (parts[2] === "check") return Response.json(connection);
      if (parts[2] === "token") {
        if (connection.kind !== "oauth") return error(400, "BAD_REQUEST", "Not an OAuth account");
        this.tokens++;
        return Response.json({
          accessToken: `access-${this.tokens}`,
          tokenType: "bearer",
          expiresAt: null,
          scopes: connection.scopes,
        });
      }
      if (parts[2] === "sign-in") {
        return Response.json({
          run: { id: "run_1", status: "running", waitingFor: null },
          url: `https://weaver.test/runs/run_1`,
        });
      }
      if (parts[2] === "fetch") {
        const request = body as ProxyRequest;
        const res = this.proxy(connection, request);
        return Response.json({
          status: res.status,
          statusText: "",
          url: request.url,
          headers: { "content-type": "application/json" },
          body: res.body,
          bodyEncoding: "utf8",
        });
      }
    }

    if (parts[0] === "oauth-apps") {
      if (parts.length === 1 && method === "GET") {
        return Response.json({ apps: [...this.apps.values()] });
      }
      if (parts.length === 1 && method === "POST") {
        const input = body as Partial<OAuthApp> & { clientSecret?: string | null };
        const id = `app_${this.apps.size + 1}`;
        const app: OAuthApp = {
          id,
          slug: input.slug ?? id,
          name: input.name ?? id,
          clientId: input.clientId ?? "",
          hasClientSecret: !!input.clientSecret,
          authorizationUrl: input.authorizationUrl ?? "",
          tokenUrl: input.tokenUrl ?? "",
          scopes: input.scopes ?? [],
          authParams: input.authParams ?? {},
          apiDomains: input.apiDomains ?? [],
          redirectUri: "https://weaver.test/api/oauth/callback",
          connectionCount: 0,
          createdAt: now,
          updatedAt: now,
        };
        this.apps.set(id, app);
        return Response.json(app);
      }
      const app = this.app(parts[1]!);
      if (!app) return error(404, "NOT_FOUND", "OAuth app not found");
      if (parts.length === 2 && method === "PATCH") {
        const input = body as Partial<OAuthApp> & { clientSecret?: string | null };
        const next: OAuthApp = {
          ...app,
          ...Object.fromEntries(
            Object.entries(input).filter(([k]) => k !== "clientSecret" && k !== "slug"),
          ),
          ...(input.clientSecret === undefined ? {} : { hasClientSecret: !!input.clientSecret }),
        };
        this.apps.set(app.id, next);
        return Response.json(next);
      }
      if (parts[2] === "connect") {
        const input = body as { label: string; returnTo?: string; state?: string };
        const link = new URL("https://provider.test/authorize");
        link.searchParams.set("returnTo", input.returnTo ?? "");
        link.searchParams.set("state", input.state ?? "");
        return Response.json({ url: link.toString(), expiresAt: now });
      }
    }
    return error(404, "NOT_FOUND", `No route ${method} ${path}`);
  }
}
