/**
 * An in-memory Scrape Weaver for tests: the parts of `/api/v1` the hub uses, behind a fake
 * `fetch`, so the real `@scrapeloom/client` is exercised without a server. It follows Weaver's
 * connect-session contract (ADR 0039): pairing without a token mints a scoped token, delivered
 * once; a scoped token sees only its granted connections (others answer 404) and their sites,
 * runs capabilities only up to its effect limit, and gets 403 for anything else; a revoked
 * token answers 401. A poll with `wait` waits (for real) until the session changes, and a
 * settled one answers at once. Tests play the person on Weaver's page with `approve`,
 * `decline` and friends; like Weaver's picker, `candidates` offers OAuth accounts of every
 * app, not just the one asked for. Not exported from the package.
 */
import type {
  Capability,
  CapabilityEffect,
  ConnectSession,
  ConnectSessionStatus,
  ConnectWant,
  Connection,
  OAuthApp,
  ProxyRequest,
  Site,
  WeaverUser,
} from "@scrapeloom/client";

import type { WorkspaceScope } from "./scope";
import type { SecretBox } from "./secrets";
import { type WeaverServer, createWeaverServer } from "./weaver";
import { pairWeaver, weaverStatus } from "./weaver-sessions";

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

/** A scoped token Weaver minted by pairing. */
export type FakeToken = {
  id: string;
  token: string;
  client: { name: string; detail: string | null };
  connections: Set<string>;
  maxEffect: CapabilityEffect;
  revoked: boolean;
};

export type FakeSession = {
  id: string;
  kind: ConnectSession["kind"];
  status: ConnectSessionStatus;
  code: string;
  waitingFor: string | null;
  error: string | null;
  connections: Connection[];
  /** Pairing: the scoped token, until it's been delivered. */
  token: string | null;
  user: WeaverUser | null;
  expiresAt: number;
  /** Pairing: the bearer for polling and cancelling. */
  pollToken: string | null;
  /** The token that made it (connect sessions). */
  creator: FakeToken | null;
  client: { name: string; detail: string | null } | null;
  want: ConnectWant | null;
  maxEffect: CapabilityEffect;
};

type Call = { method: string; path: string; query: string; body: unknown; auth: string | null };

const EFFECTS: CapabilityEffect[] = ["read", "write", "destructive"];
const SETTLED: ConnectSessionStatus[] = ["completed", "declined", "failed", "expired", "cancelled"];

export class FakeWeaver {
  readonly sites = new Map<string, Site>();
  readonly connections = new Map<string, Connection>();
  readonly apps = new Map<string, OAuthApp>();
  readonly tokens = new Map<string, FakeToken>();
  readonly sessions = new Map<string, FakeSession>();
  readonly calls: Call[] = [];
  readonly user: WeaverUser = { id: "wu_1", name: "Ann", email: "ann@example.com" };
  /** Capability runs: return the output, or throw `{code, message, status}` to fail. */
  run: (site: Site, key: string, body: { connection: string; input?: unknown }) => unknown = () =>
    null;
  /** Proxied requests: the response the site gives. */
  proxy: (connection: Connection, request: ProxyRequest) => { status: number; body: string } =
    () => ({ status: 200, body: "{}" });
  /** Whether the owner's bridge is connected (repairs of site logins wait for it otherwise). */
  bridge = true;
  /** Unauthenticated session creation answers 429 while true. */
  rateLimited = false;
  /** The clock, for expiry. */
  clock = () => Date.now();
  accessTokens = 0;
  private n = 0;
  private readonly waiters = new Map<string, Set<() => void>>();
  readonly server: WeaverServer;

  constructor(box: SecretBox) {
    this.server = createWeaverServer({
      url: "https://weaver.test",
      box,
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

  // ---------- The person, on Weaver's page ----------

  /**
   * What Weaver's page offers the person to share: for OAuth, every OAuth account they have
   * (the app asked for first, but others too); for a website, its logins (or every login).
   */
  candidates(sessionId: string): Connection[] {
    const session = this.session(sessionId);
    const all = [...this.connections.values()];
    const want = session.want;
    if (!want) return [];
    switch (want.kind) {
      case "oauth": {
        const oauth = all.filter((c) => c.kind === "oauth");
        const asked = oauth.filter((c) => want.app && c.app?.id === want.app);
        return [...asked, ...oauth.filter((c) => !asked.includes(c))];
      }
      case "site": {
        const site = want.site ? this.site(want.site) : undefined;
        return all.filter((c) => c.kind === "site" && (!site || c.site?.id === site.id));
      }
      case "repair":
        return all.filter((c) => c.id === want.connection);
    }
    return [];
  }

  /**
   * Allows a session. Pairing: mints the scoped token, with these connections granted. Connect
   * sessions: these connections are shared (granted to the token that made the session).
   */
  approve(sessionId: string, connectionIds: string[] = []): FakeSession {
    const session = this.session(sessionId);
    const connections = connectionIds.map((id) => this.connections.get(id)!);
    if (session.kind === "pair") {
      const token = this.mint(session.client!, session.maxEffect, connectionIds);
      session.token = token.token;
    } else if (session.creator) {
      for (const id of connectionIds) session.creator.connections.add(id);
    }
    session.user = this.user;
    session.connections = connections;
    session.status = "completed";
    session.waitingFor = null;
    this.changed(session);
    return session;
  }

  decline(sessionId: string): FakeSession {
    const session = this.session(sessionId);
    session.status = "declined";
    this.changed(session);
    return session;
  }

  /** A sign-in (repair) that needs the person, or that failed. */
  setStatus(
    sessionId: string,
    status: ConnectSessionStatus,
    extra: { waitingFor?: string | null; error?: string | null } = {},
  ): FakeSession {
    const session = this.session(sessionId);
    session.status = status;
    session.waitingFor = extra.waitingFor ?? null;
    session.error = extra.error ?? null;
    this.changed(session);
    return session;
  }

  /** Revokes a grant in Weaver (Settings › Connected apps). */
  revoke(token: FakeToken = this.latestToken()!): void {
    token.revoked = true;
  }

  /** Stops sharing a connection with a grant, or deletes it in Weaver (`everywhere`). */
  unshare(connectionId: string, opts: { everywhere?: boolean } = {}): void {
    for (const token of this.tokens.values()) token.connections.delete(connectionId);
    if (opts.everywhere) this.connections.delete(connectionId);
  }

  latestToken(): FakeToken | undefined {
    return [...this.tokens.values()].at(-1);
  }

  latestSession(): FakeSession | undefined {
    return [...this.sessions.values()].at(-1);
  }

  /** Pairs the workspace the real way (pair, allow, poll), sharing these connections. */
  async pair(
    scope: WorkspaceScope,
    userId: string,
    connectionIds: string[] = [],
  ): Promise<FakeToken> {
    const started = await pairWeaver(scope, this.server, { userId, workspaceName: "Test" });
    this.approve(this.latestSession()!.id, connectionIds);
    const status = await weaverStatus(
      scope,
      { box: this.server.box, weaver: this.server },
      { sessionId: started.sessionId, wait: 0 },
    );
    if (status.grant?.state !== "connected") throw new Error("Pairing didn't connect");
    return this.latestToken()!;
  }

  // ---------- Internals ----------

  /** Wakes the polls waiting on this session. */
  private changed(session: FakeSession): void {
    const waiting = this.waiters.get(session.id);
    this.waiters.delete(session.id);
    for (const wake of waiting ?? []) wake();
  }

  /** A poll's `wait`: until the session changes, or `seconds` pass; settled ones at once. */
  private async waitOn(session: FakeSession, seconds: number): Promise<void> {
    if (!(seconds > 0) || SETTLED.includes(this.view(session, false).status)) return;
    await new Promise<void>((resolve) => {
      const waiting = this.waiters.get(session.id) ?? new Set<() => void>();
      this.waiters.set(session.id, waiting);
      const wake = () => {
        clearTimeout(timer);
        waiting.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, Math.min(seconds, 25) * 1000);
      waiting.add(wake);
    });
  }

  private session(id: string): FakeSession {
    const session = this.sessions.get(id);
    if (!session) throw new Error(`No session ${id}`);
    return session;
  }

  private mint(
    client: { name: string; detail: string | null },
    maxEffect: CapabilityEffect,
    connections: string[],
  ): FakeToken {
    const id = `tok_${++this.n}`;
    const token: FakeToken = {
      id,
      token: `swk_scoped_${this.n}`,
      client,
      connections: new Set(connections),
      maxEffect,
      revoked: false,
    };
    this.tokens.set(token.token, token);
    return token;
  }

  private site(ref: string): Site | undefined {
    return this.sites.get(ref) ?? [...this.sites.values()].find((s) => s.slug === ref);
  }

  private view(session: FakeSession, deliver: boolean): ConnectSession {
    if (!SETTLED.includes(session.status) && this.clock() > session.expiresAt) {
      session.status = "expired";
    }
    const token = deliver && session.status === "completed" ? session.token : null;
    if (token) session.token = null;
    return {
      id: session.id,
      kind: session.kind,
      status: session.status,
      url: `https://weaver.test/connect/${session.id}`,
      code: session.code,
      waitingFor: session.waitingFor,
      error: session.error,
      connections: session.status === "completed" ? session.connections : [],
      token,
      user: session.status === "completed" ? session.user : null,
      expiresAt: new Date(session.expiresAt).toISOString(),
      createdAt: now,
    };
  }

  private async handle(input: string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(input);
    const path = url.pathname.replace(/^\/api\/v1/, "");
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    const auth = new Headers(init.headers).get("authorization")?.replace(/^Bearer /, "") ?? null;
    this.calls.push({ method, path, query: url.search, body, auth });
    const error = (status: number, code: string, message: string) =>
      Response.json({ error: { code, message } }, { status });
    const parts = path.split("/").filter(Boolean).map(decodeURIComponent);

    // ---- Connect sessions: without a token (pairing), with a poll token, or a scoped one.
    if (parts[0] === "connect-sessions") {
      if (auth?.startsWith("swp_")) {
        const session = [...this.sessions.values()].find((s) => s.pollToken === auth);
        if (!session || parts[1] !== session.id || parts.length !== 2) {
          return error(404, "NOT_FOUND", "Session not found");
        }
        if (method === "DELETE" && !SETTLED.includes(this.view(session, false).status)) {
          session.status = "cancelled";
          this.changed(session);
        }
        if (method === "GET") await this.waitOn(session, Number(url.searchParams.get("wait")));
        return Response.json(this.view(session, method === "GET"));
      }
    }
    let token: FakeToken | null = null;
    if (auth) {
      token = this.tokens.get(auth) ?? null;
      if (!token || token.revoked) return error(401, "UNAUTHENTICATED", "Invalid API token");
    }

    if (parts[0] === "connect-sessions") {
      if (parts.length === 1 && method === "POST") {
        const input = (body ?? {}) as {
          client?: { name?: string; detail?: string };
          want?: ConnectWant;
          maxEffect?: CapabilityEffect;
        };
        const id = `cs_${++this.n}`;
        const base = {
          id,
          code: `ABCD-${String(1000 + this.n).slice(-4)}`,
          waitingFor: null,
          error: null,
          connections: [],
          token: null,
          user: null,
          client: null,
          want: input.want ?? null,
          maxEffect: input.maxEffect ?? "write",
        } satisfies Partial<FakeSession>;
        if (!token) {
          if (this.rateLimited) {
            return Response.json(
              { error: { code: "RATE_LIMITED", message: "Too many", retryable: true } },
              { status: 429 },
            );
          }
          const name = input.client?.name?.trim();
          if (!name || name.length > 100) {
            return error(400, "BAD_REQUEST", "client.name is required");
          }
          const session: FakeSession = {
            ...base,
            kind: "pair",
            status: "pending",
            client: { name, detail: input.client?.detail ?? null },
            expiresAt: this.clock() + 10 * 60_000,
            pollToken: `swp_${this.n}`,
            creator: null,
          };
          this.sessions.set(id, session);
          return Response.json(
            { ...this.view(session, false), pollToken: session.pollToken },
            {
              status: 201,
            },
          );
        }
        if (!input.want) return error(400, "BAD_REQUEST", "want is required");
        let status: ConnectSessionStatus = "pending";
        let waitingFor: string | null = null;
        if (input.want.kind === "repair") {
          const connection = this.visible(token, input.want.connection);
          if (!connection) return error(404, "NOT_FOUND", "Connection not found");
          if (connection.kind === "site") {
            if (!this.bridge) {
              status = "waiting";
              waitingFor = "bridge";
            } else if (input.want.mode === "manual") {
              status = "waiting";
              waitingFor = "Sign in in the bridge's browser";
            } else {
              status = "working";
            }
          }
        }
        const session: FakeSession = {
          ...base,
          kind: input.want.kind,
          status,
          waitingFor,
          client: token.client,
          expiresAt: this.clock() + 30 * 60_000,
          pollToken: null,
          creator: token,
        };
        this.sessions.set(id, session);
        return Response.json({ ...this.view(session, false), pollToken: null }, { status: 201 });
      }
      const session = this.sessions.get(parts[1] ?? "");
      if (!session || !token || session.creator?.id !== token.id || parts.length !== 2) {
        return error(404, "NOT_FOUND", "Session not found");
      }
      if (method === "DELETE" && !SETTLED.includes(this.view(session, false).status)) {
        session.status = "cancelled";
        this.changed(session);
      }
      if (method === "GET") await this.waitOn(session, Number(url.searchParams.get("wait")));
      return Response.json(this.view(session, false));
    }

    if (!token) return error(401, "UNAUTHENTICATED", "An API token is required");
    const forbidden = () => error(403, "NOT_ALLOWED", "A scoped token can't do that");

    if (parts[0] === "me" && method === "GET") {
      return Response.json({
        user: this.user,
        token: {
          id: token.id,
          name: token.client.name,
          scope: {
            client: token.client,
            connections: [...token.connections],
            maxEffect: token.maxEffect,
          },
        },
      });
    }

    if (parts[0] === "grant" && method === "DELETE") {
      if (parts.length === 1) {
        token.revoked = true;
        return Response.json({ ok: true });
      }
      if (parts[1] === "connections" && parts[2]) {
        if (!token.connections.delete(parts[2])) {
          return error(404, "NOT_FOUND", "Connection not found");
        }
        return Response.json({ ok: true });
      }
    }

    if (parts[0] === "sites" && method === "GET") {
      const visibleSites = [...this.sites.values()].filter((s) => this.siteVisible(token!, s));
      if (parts.length === 1) return Response.json({ sites: visibleSites });
      const site = this.site(parts[1]!);
      if (!site || !this.siteVisible(token, site)) return error(404, "NOT_FOUND", "Site not found");
      if (parts.length === 2) return Response.json(site);
      if (parts[2] === "capabilities" && parts.length === 3) {
        return Response.json({ capabilities: site.capabilities });
      }
    }
    if (parts[0] === "sites" && parts[2] === "capabilities" && parts[4] === "run") {
      const site = this.site(parts[1]!);
      if (!site || !this.siteVisible(token, site)) return error(404, "NOT_FOUND", "Site not found");
      const run = body as { connection: string; input?: unknown };
      const connection = this.visible(token, run.connection);
      if (!connection || connection.site?.id !== site.id) {
        return error(404, "NOT_FOUND", "Connection not found");
      }
      const capability = site.capabilities.find((c) => c.key === parts[3]);
      if (!capability) return error(404, "NOT_FOUND", "Capability not found");
      if (EFFECTS.indexOf(capability.effect) > EFFECTS.indexOf(token.maxEffect)) {
        return error(403, "NOT_ALLOWED", `This grant can't run ${capability.effect} capabilities`);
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

    if (parts[0] === "connections") {
      if (parts.length === 1 && method === "GET") {
        const site = url.searchParams.get("site");
        const list = [...this.connections.values()].filter(
          (c) =>
            token!.connections.has(c.id) && (!site || c.site?.id === site || c.site?.slug === site),
        );
        return Response.json({ connections: list });
      }
      if (parts.length === 1) return forbidden();
      const connection = this.visible(token, parts[1]!);
      if (!connection) return error(404, "NOT_FOUND", "Connection not found");
      if (parts.length === 2 && method === "GET") return Response.json(connection);
      if (parts.length === 2) return forbidden();
      if (parts[2] === "check") return Response.json(connection);
      if (parts[2] === "token") {
        if (connection.kind !== "oauth") return error(400, "BAD_REQUEST", "Not an OAuth account");
        this.accessTokens++;
        return Response.json({
          accessToken: `access-${this.accessTokens}`,
          tokenType: "bearer",
          expiresAt: null,
          scopes: connection.scopes,
        });
      }
      if (parts[2] === "fetch") {
        const request = body as ProxyRequest;
        const verb = (request.method ?? "GET").toUpperCase();
        if (token.maxEffect === "read" && verb !== "GET" && verb !== "HEAD") {
          return error(403, "NOT_ALLOWED", "A read grant only sends GET and HEAD");
        }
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

    if (parts[0] === "oauth-apps" || parts[0] === "scrapers" || parts[0] === "tokens") {
      return forbidden();
    }
    return error(404, "NOT_FOUND", `No route ${method} ${path}`);
  }

  private visible(token: FakeToken, connectionId: string): Connection | undefined {
    return token.connections.has(connectionId) ? this.connections.get(connectionId) : undefined;
  }

  private siteVisible(token: FakeToken, site: Site): boolean {
    return [...token.connections].some((id) => this.connections.get(id)?.site?.id === site.id);
  }
}
