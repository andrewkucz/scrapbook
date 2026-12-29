/**
 * Scrape Weaver connect sessions (ADR 0039): pairing a workspace, connecting accounts on
 * Weaver's page (OAuth, website logins, signing in again), cancel and expiry, giving
 * connections back, a revoked grant, disconnecting, and workspace scoping. Weaver is faked
 * behind `fetch` and follows its connect-session contract; no live calls.
 */
import { schema } from "@scrapbook/db";
import { createTestDb } from "@scrapbook/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import {
  AccountCredentialResolver,
  createAccount,
  deleteAccount,
  getAccount,
  listAccounts,
} from "./accounts";
import { createConnector } from "./connectors";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { WorkspaceScope } from "./scope";
import { SecretBox } from "./secrets";
import { runSiteCapability } from "./sites";
import { createTestUser } from "./test-helpers";
import {
  WEAVER_DISCONNECTED,
  WEAVER_GRANT_PROVIDER,
  WEAVER_NOT_CONNECTED,
  createWeaverServer,
  weaverGrantRow,
} from "./weaver";
import { FakeWeaver, fakeCapability, fakeConnection, fakeSite } from "./weaver-fake";
import {
  WEAVER_TOKEN_GRACE_MS,
  cancelWeaverSession,
  connectAccounts,
  connectStatus,
  disconnectWeaver,
  pairWeaver,
  sweepWeaverSessions,
  weaverConnected,
  weaverStatus,
} from "./weaver-sessions";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
const box = new SecretBox(Buffer.alloc(32, 2).toString("base64"));
afterAll(() => db.$client.end());

function oauthSpec() {
  return {
    openapi: "3.1.0",
    info: { title: "OAuth API", version: "1" },
    servers: [{ url: "https://api.oauth.test/v1" }],
    paths: { "/me": { get: { operationId: "me", responses: { "200": { description: "ok" } } } } },
    components: {
      securitySchemes: {
        oauth: {
          type: "oauth2",
          flows: {
            authorizationCode: {
              authorizationUrl: "https://oauth.test/authorize",
              tokenUrl: "https://oauth.test/token",
              scopes: { read: "Read", write: "Write" },
            },
          },
        },
      },
    },
  };
}

const oauthConnection = (id: string, label = id) =>
  fakeConnection({
    id,
    kind: "oauth",
    label,
    app: { id: "app_1", slug: "oapi", name: "OAuth API" },
    // The app's API domains in Weaver: they cover the connector's host, api.oauth.test.
    domains: ["oauth.test"],
    scopes: ["read", "write"],
  });

async function workspace(key: string) {
  const user = await createTestUser(db);
  const ws = await createWorkspace(db, user.id, { key, name: key });
  return { user, ws, scope: new WorkspaceScope(db, ws.id) };
}

describe("pairing a workspace with Scrape Weaver", () => {
  it("pairs through Weaver's page and keeps the token, delivered once, sealed", async () => {
    const fake = new FakeWeaver(box);
    const deps = { box, weaver: fake.server };
    const { user, scope } = await workspace("pair_ok");

    expect(await weaverStatus(scope, { box, weaver: null })).toEqual({
      configured: false,
      url: null,
      grant: null,
      session: null,
    });
    expect(await weaverStatus(scope, deps)).toEqual({
      configured: true,
      url: "https://weaver.test",
      grant: null,
      session: null,
    });
    await expect(connectAccounts(scope, deps, user.id, { kind: "newSite" })).rejects.toThrow(
      WEAVER_NOT_CONNECTED,
    );

    const started = await pairWeaver(scope, fake.server, {
      userId: user.id,
      workspaceName: "Home",
    });
    expect(started).toMatchObject({ code: expect.any(String), url: expect.any(String) });
    // Pairing has no token; Weaver shows the person who's asking.
    const create = fake.calls.findLast((c) => c.path === "/connect-sessions")!;
    expect(create).toMatchObject({ method: "POST", auth: null });
    expect(create.body).toEqual({ client: { name: "scrapbook", detail: "Home" } });
    const session = fake.latestSession()!;
    expect(session).toMatchObject({ kind: "pair", maxEffect: "write" });
    // The poll token is sealed at rest.
    const [row] = await scope.findMany(schema.weaverSessions);
    expect(row!.pollToken).not.toContain(session.pollToken!);
    expect(box.open(row!.pollToken!)).toBe(session.pollToken);

    const pending = await weaverStatus(scope, deps, { sessionId: started.sessionId, wait: 0 });
    expect(pending).toMatchObject({ grant: null, session: { purpose: "pair", status: "pending" } });
    expect(fake.calls.findLast((c) => c.path.startsWith("/connect-sessions/"))).toMatchObject({
      auth: session.pollToken,
      method: "GET",
    });

    fake.approve(session.id);
    const done = await weaverStatus(scope, deps, { sessionId: started.sessionId, wait: 0 });
    expect(done).toMatchObject({
      session: { status: "completed" },
      grant: {
        state: "connected",
        user: "ann@example.com",
        access: { connections: 0, maxEffect: "write" },
      },
    });
    // Weaver sent the token once; the hub sealed it into the grant.
    expect(session.token).toBeNull();
    const grant = (await weaverGrantRow(scope))!;
    const token = fake.latestToken()!.token;
    expect(grant.credentials).not.toContain(token);
    expect(box.open(grant.credentials)).toEqual({ type: "bearer", token });
    expect(await weaverConnected(scope)).toBe(true);
    // The settled session answers from here.
    const polls = fake.calls.filter((c) => c.path.startsWith("/connect-sessions/")).length;
    expect(
      (await weaverStatus(scope, deps, { sessionId: started.sessionId })).session,
    ).toMatchObject({ status: "completed" });
    expect(fake.calls.filter((c) => c.path.startsWith("/connect-sessions/")).length).toBe(polls);
    const [settled] = await scope.findMany(schema.weaverSessions);
    expect(settled!.pollToken).toBeNull();

    await expect(
      pairWeaver(scope, fake.server, { userId: user.id, workspaceName: "Home" }),
    ).rejects.toThrow(/already connected/);
  });

  it("hides the grant from accounts and from every credential reader but Weaver's", async () => {
    const fake = new FakeWeaver(box);
    const { user, scope, ws } = await workspace("pair_hidden");
    await fake.pair(scope, user.id);
    const grant = (await weaverGrantRow(scope))!;
    expect(grant.provider).toBe(WEAVER_GRANT_PROVIDER);

    expect(await listAccounts(scope, box)).toEqual([]);
    await expect(getAccount(scope, box, grant.id)).rejects.toThrow(NotFoundError);
    await expect(deleteAccount(scope, grant.id)).rejects.toThrow(NotFoundError);
    await expect(
      createAccount(scope, box, {
        provider: WEAVER_GRANT_PROVIDER,
        label: "x",
        credential: { type: "bearer", token: "t" },
      }),
    ).rejects.toThrow(ValidationError);
    // An API importer resolves by provider: it can't borrow the grant's token.
    await expect(
      new AccountCredentialResolver(scope, box, fake.server).resolve({
        workspaceId: ws.id,
        provider: WEAVER_GRANT_PROVIDER,
        accountId: grant.id,
      }),
    ).rejects.toThrow();
  });

  it("settles declined, expired and cancelled pairings without a grant", async () => {
    const fake = new FakeWeaver(box);
    const deps = { box, weaver: fake.server };
    const { user, scope } = await workspace("pair_settle");
    const pair = () => pairWeaver(scope, fake.server, { userId: user.id, workspaceName: "W" });

    const declined = await pair();
    fake.decline(fake.latestSession()!.id);
    expect(
      await weaverStatus(scope, deps, { sessionId: declined.sessionId, wait: 0 }),
    ).toMatchObject({ grant: null, session: { status: "declined" } });

    const expired = await pair();
    fake.clock = () => Date.now() + 11 * 60_000;
    expect(
      await weaverStatus(scope, deps, { sessionId: expired.sessionId, wait: 0 }),
    ).toMatchObject({ grant: null, session: { status: "expired" } });
    fake.clock = () => Date.now();

    const cancelled = await pair();
    expect(await cancelWeaverSession(scope, deps, cancelled.sessionId)).toMatchObject({
      status: "cancelled",
    });
    expect(fake.latestSession()!.status).toBe("cancelled");
    // Allowing it in Weaver afterwards changes nothing here.
    expect(
      await weaverStatus(scope, deps, { sessionId: cancelled.sessionId, wait: 0 }),
    ).toMatchObject({ grant: null, session: { status: "cancelled" } });
    expect(await weaverConnected(scope)).toBe(false);
  });
});

describe("connecting accounts on Weaver's page", () => {
  const fake = new FakeWeaver(box);
  const deps = { box, weaver: fake.server };
  let scope: WorkspaceScope;
  let workspaceId: string;
  let userId: string;
  let connectorId: string;
  let accountId: string;

  const connect = (input: Parameters<typeof connectAccounts>[3]) =>
    connectAccounts(scope, deps, userId, input);
  const poll = (sessionId: string, s = scope) => connectStatus(s, deps, sessionId, { wait: 0 });
  const approveLatest = (ids: string[]) => fake.approve(fake.latestSession()!.id, ids);

  beforeAll(async () => {
    const w = await workspace("connect_ws");
    scope = w.scope;
    workspaceId = w.ws.id;
    userId = w.user.id;
    await fake.pair(scope, userId);
    connectorId = (
      await createConnector(scope, { name: "OAuth API", provider: "oapi", spec: oauthSpec() })
    ).id;
    fake.addConnection(oauthConnection("conn_oauth", "Main"));
  });

  it("connects an OAuth account, suggesting the app from the spec, and links it once", async () => {
    const started = await connect({ kind: "oauth", connectorId, label: "Main" });
    const create = fake.calls.findLast((c) => c.path === "/connect-sessions")!;
    expect(create.auth).toBe(fake.latestToken()!.token);
    // Endpoints and scopes come from the spec; never a secret.
    expect(fake.latestSession()!.want).toEqual({
      kind: "oauth",
      label: "Main",
      suggest: {
        name: "OAuth API",
        authorizationUrl: "https://oauth.test/authorize",
        tokenUrl: "https://oauth.test/token",
        scopes: ["read", "write"],
        authParams: { access_type: "offline", prompt: "consent" },
        apiDomains: ["api.oauth.test"],
      },
    });
    expect(await poll(started.sessionId)).toMatchObject({ status: "pending" });

    approveLatest(["conn_oauth"]);
    // Two polls at once (two tabs) link it once.
    const [a, b] = await Promise.all([poll(started.sessionId), poll(started.sessionId)]);
    expect(a).toMatchObject({
      status: "completed",
      accounts: [{ provider: "oapi", label: "Main" }],
    });
    expect(b.accounts).toEqual(a.accounts);
    accountId = a.accounts[0]!.id;
    const accounts = await listAccounts(scope, box);
    expect(accounts).toMatchObject([
      {
        id: accountId,
        credentialType: "weaver",
        connection: { id: "conn_oauth", kind: "oauth" },
        scopes: ["read", "write"],
      },
    ]);
    const [stored] = await scope.findMany(schema.accounts, {
      where: eq(schema.accounts.id, accountId),
    });
    expect(box.open(stored!.credentials)).toEqual({
      type: "weaver",
      connectionId: "conn_oauth",
      kind: "oauth",
      appId: "app_1",
    });

    // Each use asks Weaver for a fresh token, with the grant; nothing is cached here.
    const resolver = new AccountCredentialResolver(scope, box, fake.server);
    const ref = { workspaceId, provider: "oapi", accountId };
    expect(await resolver.resolve(ref)).toMatchObject({ type: "oauth2", accessToken: "access-1" });
    expect(await resolver.resolve(ref)).toMatchObject({ type: "oauth2", accessToken: "access-2" });
    await expect(new AccountCredentialResolver(scope, box, null).resolve(ref)).rejects.toThrow(
      ConflictError,
    );

    // Connecting again offers the app this connector's accounts use; sharing the same
    // connection again links nothing new.
    const again = await connect({ kind: "oauth", connectorId });
    expect(fake.latestSession()!.want).toMatchObject({ kind: "oauth", app: "app_1" });
    approveLatest(["conn_oauth"]);
    expect((await poll(again.sessionId)).accounts.map((x) => x.id)).toEqual([accountId]);
    expect(await listAccounts(scope, box)).toHaveLength(1);
  });

  it("re-authorizes an account with a repair session", async () => {
    const started = await connect({ kind: "repair", accountId });
    expect(fake.latestSession()!.want).toEqual({ kind: "repair", connection: "conn_oauth" });
    approveLatest(["conn_oauth"]);
    expect(await poll(started.sessionId)).toMatchObject({
      status: "completed",
      accounts: [{ id: accountId }],
    });
  });

  it("cancels a session, here and in Weaver, and keeps the first outcome", async () => {
    const started = await connect({ kind: "oauth", connectorId });
    expect(await cancelWeaverSession(scope, deps, started.sessionId)).toMatchObject({
      status: "cancelled",
    });
    const session = fake.latestSession()!;
    expect(session.status).toBe("cancelled");
    expect(fake.calls.findLast((c) => c.method === "DELETE")!.path).toBe(
      `/connect-sessions/${session.id}`,
    );
    expect(await poll(started.sessionId)).toMatchObject({ status: "cancelled", accounts: [] });

    // One that expires in Weaver settles as expired.
    const expiring = await connect({ kind: "oauth", connectorId });
    fake.clock = () => Date.now() + 31 * 60_000;
    expect(await poll(expiring.sessionId)).toMatchObject({ status: "expired" });
    fake.clock = () => Date.now();
  });

  it("shows an account Weaver stopped sharing as removed, and connecting it again revives it", async () => {
    fake.unshare("conn_oauth");
    const resolver = new AccountCredentialResolver(scope, box, fake.server);
    await expect(resolver.resolve({ workspaceId, provider: "oapi", accountId })).rejects.toThrow(
      /removed in Scrape Weaver/,
    );
    expect((await getAccount(scope, box, accountId)).credentialType).toBe("removed");

    // Repairing it connects it (or another) again: the connector's OAuth flow.
    const started = await connect({ kind: "repair", accountId });
    expect(fake.latestSession()!.want).toMatchObject({ kind: "oauth", label: "Main" });
    approveLatest(["conn_oauth"]);
    expect((await poll(started.sessionId)).accounts.map((a) => a.id)).toEqual([accountId]);
    expect((await getAccount(scope, box, accountId)).credentialType).toBe("weaver");

    // A repair that Weaver answers 404 for falls back the same way.
    fake.unshare("conn_oauth");
    const fallback = await connect({ kind: "repair", accountId });
    expect(fake.latestSession()!.want).toMatchObject({ kind: "oauth" });
    expect((await getAccount(scope, box, accountId)).credentialType).toBe("removed");
    approveLatest(["conn_oauth"]);
    await poll(fallback.sessionId);
    expect((await getAccount(scope, box, accountId)).credentialType).toBe("weaver");
  });

  it("gives a connection back when its last account here is deleted", async () => {
    const token = fake.latestToken()!;
    expect(token.connections.has("conn_oauth")).toBe(true);

    // A second connector using the same Weaver account.
    const other = await createConnector(scope, {
      name: "OAuth API 2",
      provider: "oapi_two",
      spec: oauthSpec(),
    });
    const started = await connect({ kind: "oauth", connectorId: other.id });
    approveLatest(["conn_oauth"]);
    const second = (await poll(started.sessionId)).accounts[0]!.id;
    expect(second).not.toBe(accountId);

    const releases = () =>
      fake.calls.filter((c) => c.method === "DELETE" && c.path.startsWith("/grant/"));
    // Still used by the other account: kept.
    await deleteAccount(scope, accountId, deps);
    expect(releases()).toHaveLength(0);
    expect(token.connections.has("conn_oauth")).toBe(true);
    // The last one goes: given back.
    await deleteAccount(scope, second, deps);
    expect(releases().map((c) => c.path)).toEqual(["/grant/connections/conn_oauth"]);
    expect(token.connections.has("conn_oauth")).toBe(false);
    expect(fake.connections.has("conn_oauth")).toBe(true);

    // Weaver already dropped it (404): deleting still works.
    const third = await connect({ kind: "oauth", connectorId });
    approveLatest(["conn_oauth"]);
    const id = (await poll(third.sessionId)).accounts[0]!.id;
    fake.unshare("conn_oauth");
    expect(await deleteAccount(scope, id, deps)).toBe(true);
  });

  it("keeps sessions, accounts and grants to their workspace", async () => {
    const other = await workspace("connect_other");
    const started = await connect({ kind: "oauth", connectorId });
    const weaverSessionId = fake.latestSession()!.id;
    const otherDeps = { box, weaver: fake.server };
    // Another workspace can't poll, cancel or complete it, even when paired itself.
    await expect(poll(started.sessionId, other.scope)).rejects.toThrow(NotFoundError);
    await fake.pair(other.scope, other.user.id);
    await expect(poll(started.sessionId, other.scope)).rejects.toThrow(NotFoundError);
    await expect(cancelWeaverSession(other.scope, otherDeps, started.sessionId)).rejects.toThrow(
      NotFoundError,
    );
    await expect(
      weaverStatus(other.scope, otherDeps, { sessionId: started.sessionId }),
    ).rejects.toThrow(NotFoundError);
    await expect(
      connectAccounts(other.scope, otherDeps, other.user.id, { kind: "repair", accountId }),
    ).rejects.toThrow(NotFoundError);
    await expect(
      connectAccounts(other.scope, otherDeps, other.user.id, { kind: "oauth", connectorId }),
    ).rejects.toThrow(NotFoundError);

    // Completing it in its own workspace links there only.
    fake.addConnection(oauthConnection("conn_ws", "Scoped"));
    fake.approve(weaverSessionId, ["conn_ws"]);
    expect(await poll(started.sessionId)).toMatchObject({
      status: "completed",
      accounts: [{ label: "Scoped" }],
    });
    expect(await listAccounts(other.scope, box)).toEqual([]);
    // The other workspace's grant doesn't see this one's connections.
    expect(fake.latestToken()!.connections.has("conn_ws")).toBe(false);
  });
});

describe("a grant Weaver turned away, and disconnecting", () => {
  it("marks the workspace disconnected on a 401, and pairs again", async () => {
    const fake = new FakeWeaver(box);
    const deps = { box, weaver: fake.server };
    const { user, scope } = await workspace("revoked");
    await fake.pair(scope, user.id);
    fake.revoke();

    expect(await weaverStatus(scope, deps)).toMatchObject({
      grant: { state: "disconnected", user: "ann@example.com", access: null },
    });
    expect(await weaverConnected(scope)).toBe(false);
    await expect(connectAccounts(scope, deps, user.id, { kind: "newSite" })).rejects.toThrow(
      WEAVER_DISCONNECTED,
    );

    // Pairing again replaces the revoked grant.
    await fake.pair(scope, user.id);
    expect(await weaverStatus(scope, deps)).toMatchObject({ grant: { state: "connected" } });
    expect(
      await scope.findMany(schema.accounts, {
        where: eq(schema.accounts.provider, WEAVER_GRANT_PROVIDER),
      }),
    ).toHaveLength(1);
  });

  it("revokes the grant in Weaver and forgets it, cancelling sessions in progress", async () => {
    const fake = new FakeWeaver(box);
    const deps = { box, weaver: fake.server };
    const { user, scope } = await workspace("disconnect");
    await fake.pair(scope, user.id);
    const token = fake.latestToken()!;
    const started = await connectAccounts(scope, deps, user.id, { kind: "newSite" });

    // Weaver unreachable: nothing is forgotten, so it can be revoked later.
    const down = createWeaverServer({
      url: "https://weaver.test",
      box,
      fetch: () => Promise.reject(new TypeError("fetch failed")),
    });
    await expect(disconnectWeaver(scope, { box, weaver: down })).rejects.toThrow(/Connected apps/);
    expect(await weaverConnected(scope)).toBe(true);

    expect(await disconnectWeaver(scope, deps)).toBe(true);
    expect(token.revoked).toBe(true);
    expect(await weaverGrantRow(scope)).toBeNull();
    expect((await weaverStatus(scope, deps)).grant).toBeNull();
    expect(await connectStatus(scope, deps, started.sessionId, { wait: 0 })).toMatchObject({
      status: "cancelled",
    });
    // Disconnecting twice is fine.
    expect(await disconnectWeaver(scope, deps)).toBe(true);
  });
});

describe("the grant's limits", () => {
  it("runs capabilities only up to the grant's effect, as Weaver decides", async () => {
    const fake = new FakeWeaver(box);
    const deps = { box, weaver: fake.server };
    const { user, scope } = await workspace("limits");
    fake.addSite(
      fakeSite({
        id: "site_1",
        slug: "shelf",
        capabilities: [
          fakeCapability({ key: "add", effect: "write" }),
          fakeCapability({ key: "wipe", effect: "destructive" }),
        ],
      }),
    );
    fake.addConnection(
      fakeConnection({ id: "conn_1", site: { id: "site_1", slug: "shelf", name: "shelf" } }),
    );
    await fake.pair(scope, user.id);
    const started = await connectAccounts(scope, deps, user.id, { kind: "newSite" });
    fake.approve(fake.latestSession()!.id, ["conn_1"]);
    const session = await connectStatus(scope, deps, started.sessionId, { wait: 0 });
    const accountId = session.accounts[0]!.id;
    fake.run = () => ({ ok: true });

    expect(
      await runSiteCapability(scope, { provider: "shelf", key: "add", accountId, input: {} }, deps),
    ).toEqual({ ok: true });
    await expect(
      runSiteCapability(scope, { provider: "shelf", key: "wipe", accountId, input: {} }, deps),
    ).rejects.toThrow(/can.t run destructive/);
  });
});

function todoSpec() {
  return {
    ...oauthSpec(),
    info: { title: "Todo API", version: "1" },
    servers: [{ url: "https://api.todo.test/v1" }],
  };
}

describe("only what was asked for is linked (review regressions)", () => {
  it("refuses an OAuth account of another app, gives it back, and says why", async () => {
    const fake = new FakeWeaver(box);
    const deps = { box, weaver: fake.server };
    const { user, ws, scope } = await workspace("only_asked");
    await fake.pair(scope, user.id);
    const todo = await createConnector(scope, { name: "Todo", provider: "todo", spec: todoSpec() });
    fake.addConnection(
      fakeConnection({
        id: "conn_google",
        kind: "oauth",
        label: "ann@gmail",
        app: { id: "app_google", slug: "google", name: "Google" },
        domains: ["googleapis.com"],
      }),
    );
    fake.addConnection(
      fakeConnection({
        id: "conn_todo",
        kind: "oauth",
        label: "Ann's todos",
        app: { id: "app_todo", slug: "todo", name: "Todo" },
        domains: ["todo.test"],
      }),
    );
    const started = await connectAccounts(scope, deps, user.id, {
      kind: "oauth",
      connectorId: todo.id,
    });
    const weaverSession = fake.latestSession()!;
    // Like Weaver's picker, accounts of every app are offered.
    expect(fake.candidates(weaverSession.id).map((c) => c.id)).toEqual([
      "conn_google",
      "conn_todo",
    ]);
    fake.approve(weaverSession.id, ["conn_google", "conn_todo"]);
    const done = await connectStatus(scope, deps, started.sessionId, { wait: 0 });
    expect(done).toMatchObject({
      status: "completed",
      accounts: [{ provider: "todo", label: "Ann's todos" }],
      skipped: [
        {
          label: "ann@gmail",
          reason: expect.stringContaining("may not send tokens to api.todo.test"),
        },
      ],
    });
    // The Google account is given back: this workspace can't use it, and no token goes to Todo.
    const token = fake.latestToken()!;
    expect([...token.connections]).toEqual(["conn_todo"]);
    expect(fake.calls.filter((c) => c.method === "DELETE").map((c) => c.path)).toEqual([
      "/grant/connections/conn_google",
    ]);
    expect((await listAccounts(scope, box)).map((a) => a.connection?.id)).toEqual(["conn_todo"]);
    const credential = await new AccountCredentialResolver(scope, box, fake.server).resolve({
      workspaceId: ws.id,
      provider: "todo",
      accountId: done.accounts[0]!.id,
    });
    expect(credential).toMatchObject({ type: "oauth2" });

    // The first account pins the connector's app: next time it's asked for, and an account of
    // another app is refused even when its domains would do.
    const [pinned] = await scope.findMany(schema.connectors, {
      where: eq(schema.connectors.id, todo.id),
    });
    expect(pinned!.config).toMatchObject({ weaverAppId: "app_todo" });
    fake.addConnection(
      fakeConnection({
        id: "conn_lookalike",
        kind: "oauth",
        label: "Lookalike",
        app: { id: "app_x", slug: "x", name: "Lookalike" },
        domains: ["todo.test"],
      }),
    );
    const again = await connectAccounts(scope, deps, user.id, {
      kind: "oauth",
      connectorId: todo.id,
    });
    expect(fake.latestSession()!.want).toMatchObject({ kind: "oauth", app: "app_todo" });
    fake.approve(fake.latestSession()!.id, ["conn_lookalike"]);
    expect(await connectStatus(scope, deps, again.sessionId, { wait: 0 })).toMatchObject({
      status: "completed",
      accounts: [],
      skipped: [{ label: "Lookalike", reason: expect.stringContaining("Lookalike") }],
    });
    expect(token.connections.has("conn_lookalike")).toBe(false);
  });

  it("finds the connector's app from its accounts, current or removed", async () => {
    const fake = new FakeWeaver(box);
    const deps = { box, weaver: fake.server };
    const { user, scope } = await workspace("known_app");
    await fake.pair(scope, user.id);
    const connector = await createConnector(scope, {
      name: "OAuth API",
      provider: "oapi",
      spec: oauthSpec(),
    });
    fake.addConnection(oauthConnection("conn_a", "A"));
    const first = await connectAccounts(scope, deps, user.id, {
      kind: "oauth",
      connectorId: connector.id,
    });
    fake.approve(fake.latestSession()!.id, ["conn_a"]);
    const accountId = (await connectStatus(scope, deps, first.sessionId, { wait: 0 })).accounts[0]!
      .id;
    // As after the 0039 migration: nothing pinned on the connector, the account removed and
    // its connection not shared with this grant.
    await scope.update(schema.connectors, connector.id, { config: { baseUrl: null } });
    fake.unshare("conn_a");
    await expect(
      new AccountCredentialResolver(scope, box, fake.server).resolve({
        workspaceId: scope.workspaceId,
        provider: "oapi",
        accountId,
      }),
    ).rejects.toThrow(/removed/);
    await connectAccounts(scope, deps, user.id, { kind: "oauth", connectorId: connector.id });
    expect(fake.latestSession()!.want).toMatchObject({ kind: "oauth", app: "app_1" });

    // A pin the migration kept from 0038's OAuth settings counts too.
    await scope.update(schema.connectors, connector.id, { config: { weaverAppId: "app_old" } });
    await connectAccounts(scope, deps, user.id, { kind: "oauth", connectorId: connector.id });
    expect(fake.latestSession()!.want).toMatchObject({ app: "app_old" });
  });

  it("gives each account its own label from Weaver", async () => {
    const fake = new FakeWeaver(box);
    const deps = { box, weaver: fake.server };
    const { user, scope } = await workspace("labels");
    await fake.pair(scope, user.id);
    const connector = await createConnector(scope, {
      name: "OAuth API",
      provider: "oapi",
      spec: oauthSpec(),
    });
    fake.addConnection(oauthConnection("conn_w", "Work"));
    fake.addConnection(oauthConnection("conn_h", "Home"));
    const started = await connectAccounts(scope, deps, user.id, {
      kind: "oauth",
      connectorId: connector.id,
      label: "Main",
    });
    fake.approve(fake.latestSession()!.id, ["conn_w", "conn_h"]);
    const done = await connectStatus(scope, deps, started.sessionId, { wait: 0 });
    expect(done.accounts.map((a) => a.label).sort()).toEqual(["Home", "Work"]);
  });

  it("doesn't settle while Weaver can't be told to take back what isn't used", async () => {
    const fake = new FakeWeaver(box);
    let failRelease = true;
    const server = createWeaverServer({
      url: "https://weaver.test",
      box,
      fetch: async (input, init) => {
        if (failRelease && init?.method === "DELETE" && input.includes("/grant/connections/")) {
          return Response.json({ error: { code: "INTERNAL", message: "down" } }, { status: 500 });
        }
        return fake.server.fetch!(input, init);
      },
    })!;
    const deps = { box, weaver: server };
    const { user, scope } = await workspace("release_retry");
    await fake.pair(scope, user.id);
    const connector = await createConnector(scope, {
      name: "Todo",
      provider: "todo",
      spec: todoSpec(),
    });
    fake.addConnection(oauthConnection("conn_other", "Other"));
    const started = await connectAccounts(scope, deps, user.id, {
      kind: "oauth",
      connectorId: connector.id,
    });
    fake.approve(fake.latestSession()!.id, ["conn_other"]);
    await expect(connectStatus(scope, deps, started.sessionId, { wait: 0 })).rejects.toThrow(
      /stop sharing/,
    );
    const row = await scope.findById(schema.weaverSessions, started.sessionId);
    expect(row!.settledAt).toBeNull();
    failRelease = false;
    expect(await connectStatus(scope, deps, started.sessionId, { wait: 0 })).toMatchObject({
      status: "completed",
      skipped: [{ label: "Other" }],
    });
    expect(fake.latestToken()!.connections.size).toBe(0);
  });
});

describe("polls that race (review regressions)", () => {
  it("never lets a slower poll undo a settled pairing", async () => {
    const fake = new FakeWeaver(box);
    let meanwhile: (() => Promise<void>) | null = null;
    const server = createWeaverServer({
      url: "https://weaver.test",
      box,
      fetch: async (input, init) => {
        const res = await fake.server.fetch!(input, init);
        if (
          meanwhile &&
          (init?.method ?? "GET") === "GET" &&
          input.includes("/connect-sessions/")
        ) {
          const run = meanwhile;
          meanwhile = null;
          await run(); // another poll completes while this one's "pending" is on its way
        }
        return res;
      },
    })!;
    const deps = { box, weaver: server };
    const { user, scope } = await workspace("race_pair");
    const started = await pairWeaver(scope, server, { userId: user.id, workspaceName: "W" });
    meanwhile = async () => {
      fake.approve(fake.latestSession()!.id);
      const fast = await weaverStatus(scope, deps, { sessionId: started.sessionId, wait: 0 });
      expect(fast.session?.status).toBe("completed");
    };
    const slow = await weaverStatus(scope, deps, { sessionId: started.sessionId, wait: 0 });
    expect(slow).toMatchObject({ session: { status: "completed" }, grant: { state: "connected" } });
    const [row] = await scope.findMany(schema.weaverSessions);
    expect(row).toMatchObject({ status: "completed", pollToken: null });
    // Later reads and a cancel answer from the settled row.
    expect(
      (await weaverStatus(scope, deps, { sessionId: started.sessionId, wait: 0 })).session,
    ).toMatchObject({ status: "completed" });
    expect(await cancelWeaverSession(scope, deps, started.sessionId)).toMatchObject({
      status: "completed",
    });
  });

  it("links once when two waiting polls see the same completion", async () => {
    const fake = new FakeWeaver(box);
    const deps = { box, weaver: fake.server };
    const { user, scope } = await workspace("race_wait");
    await fake.pair(scope, user.id);
    const connector = await createConnector(scope, {
      name: "OAuth API",
      provider: "oapi",
      spec: oauthSpec(),
    });
    fake.addConnection(oauthConnection("conn_1", "One"));
    const started = await connectAccounts(scope, deps, user.id, {
      kind: "oauth",
      connectorId: connector.id,
    });
    // Both polls wait in Weaver until the person allows it.
    const polls = [
      connectStatus(scope, deps, started.sessionId, { wait: 5 }),
      connectStatus(scope, deps, started.sessionId, { wait: 5 }),
    ];
    await new Promise((r) => setTimeout(r, 50));
    fake.approve(fake.latestSession()!.id, ["conn_1"]);
    const [a, b] = await Promise.all(polls);
    expect(a).toMatchObject({ status: "completed", accounts: [{ label: "One" }] });
    expect(b!.accounts).toEqual(a!.accounts);
    expect(await listAccounts(scope, box)).toHaveLength(1);
  });

  it("pairs once when two waiting polls race for the one-time token", async () => {
    const fake = new FakeWeaver(box);
    const deps = { box, weaver: fake.server };
    const { user, scope } = await workspace("race_token");
    const started = await pairWeaver(scope, fake.server, { userId: user.id, workspaceName: "W" });
    const polls = [
      weaverStatus(scope, deps, { sessionId: started.sessionId, wait: 5 }),
      weaverStatus(scope, deps, { sessionId: started.sessionId, wait: 5 }),
    ];
    await new Promise((r) => setTimeout(r, 50));
    fake.approve(fake.latestSession()!.id);
    const answers = await Promise.all(polls);
    // One saved the token; the other may have seen "completed" without it, and waited.
    expect(answers.map((a) => a.session!.status)).toContain("completed");
    for (const a of answers) expect(["completed", "working"]).toContain(a.session!.status);
    expect(
      (await weaverStatus(scope, deps, { sessionId: started.sessionId, wait: 0 })).session,
    ).toMatchObject({ status: "completed" });
    expect(await weaverConnected(scope)).toBe(true);
  });

  it("fails a pairing whose token went to a request that didn't finish: pair again", async () => {
    const fake = new FakeWeaver(box);
    let lose = false;
    const server = createWeaverServer({
      url: "https://weaver.test",
      box,
      fetch: async (input, init) => {
        const res = await fake.server.fetch!(input, init);
        if (lose && input.includes("/connect-sessions/")) {
          lose = false;
          throw new TypeError("fetch failed"); // Weaver sent the token; the answer was lost
        }
        return res;
      },
    })!;
    const deps = { box, weaver: server };
    const { user, scope } = await workspace("lost_token");
    const started = await pairWeaver(scope, server, { userId: user.id, workspaceName: "W" });
    fake.approve(fake.latestSession()!.id);
    lose = true;
    await expect(
      weaverStatus(scope, deps, { sessionId: started.sessionId, wait: 0 }),
    ).rejects.toThrow();
    // At first it may be another poll saving it…
    expect(
      (await weaverStatus(scope, deps, { sessionId: started.sessionId, wait: 0 })).session,
    ).toMatchObject({ status: "working" });
    // …but not after the grace.
    const [row] = await scope.findMany(schema.weaverSessions);
    await scope.update(schema.weaverSessions, row!.id, {
      result: { tokenMissingAt: new Date(Date.now() - WEAVER_TOKEN_GRACE_MS - 1).toISOString() },
    });
    const failed = await weaverStatus(scope, deps, { sessionId: started.sessionId, wait: 0 });
    expect(failed).toMatchObject({
      grant: null,
      session: { status: "failed", error: expect.stringContaining("Pair again") },
    });
    expect(
      (await weaverStatus(scope, deps, { sessionId: started.sessionId, wait: 0 })).session,
    ).toMatchObject({ status: "failed" });
  });

  it("settles an unsettled pairing without its poll token instead of crashing", async () => {
    const fake = new FakeWeaver(box);
    const deps = { box, weaver: fake.server };
    const { user, scope } = await workspace("no_poll_token");
    const started = await pairWeaver(scope, fake.server, { userId: user.id, workspaceName: "W" });
    await scope.update(schema.weaverSessions, started.sessionId, { pollToken: null });
    expect(
      (await weaverStatus(scope, deps, { sessionId: started.sessionId, wait: 0 })).session,
    ).toMatchObject({ status: "failed", error: expect.stringContaining("Pair again") });
    const again = await pairWeaver(scope, fake.server, { userId: user.id, workspaceName: "W" });
    await scope.update(schema.weaverSessions, again.sessionId, { pollToken: null });
    expect(await cancelWeaverSession(scope, deps, again.sessionId)).toMatchObject({
      status: "cancelled",
    });
  });
});

describe("sessions nobody watches (review regressions)", () => {
  it("links a session cancelled just after it completed in Weaver", async () => {
    const fake = new FakeWeaver(box);
    const deps = { box, weaver: fake.server };
    const { user, scope } = await workspace("cancel_late");
    await fake.pair(scope, user.id);
    const connector = await createConnector(scope, {
      name: "OAuth API",
      provider: "oapi",
      spec: oauthSpec(),
    });
    fake.addConnection(oauthConnection("conn_1", "One"));
    const started = await connectAccounts(scope, deps, user.id, {
      kind: "oauth",
      connectorId: connector.id,
    });
    fake.approve(fake.latestSession()!.id, ["conn_1"]);
    // The dialog was closed (which cancels) after the person finished in Weaver.
    expect(await cancelWeaverSession(scope, deps, started.sessionId)).toMatchObject({
      status: "completed",
      accounts: [{ label: "One" }],
    });
  });

  it("sweeps sessions that completed in Weaver while no one polled them", async () => {
    const fake = new FakeWeaver(box);
    const deps = { box, weaver: fake.server };
    const a = await workspace("sweep_a");
    const b = await workspace("sweep_b");
    const tokenA = await fake.pair(a.scope, a.user.id);
    const connector = await createConnector(a.scope, {
      name: "Todo",
      provider: "todo",
      spec: todoSpec(),
    });
    fake.addConnection(
      fakeConnection({
        id: "conn_todo",
        kind: "oauth",
        label: "Todos",
        app: { id: "app_todo", slug: "todo", name: "Todo" },
        domains: ["api.todo.test"],
      }),
    );
    fake.addConnection(oauthConnection("conn_wrong", "Wrong"));
    await connectAccounts(a.scope, deps, a.user.id, { kind: "oauth", connectorId: connector.id });
    fake.approve(fake.latestSession()!.id, ["conn_todo", "conn_wrong"]);
    // Another workspace's pairing, allowed in Weaver, its tab long closed.
    await pairWeaver(b.scope, fake.server, { userId: b.user.id, workspaceName: "B" });
    fake.approve(fake.latestSession()!.id);
    const c = await workspace("sweep_c");
    const pending = await pairWeaver(c.scope, fake.server, {
      userId: c.user.id,
      workspaceName: "C",
    });
    const workspaceIds = [a.ws.id, b.ws.id, c.ws.id];

    // Quiet rows only (a minute by default), so a session someone is watching is left alone.
    expect(await sweepWeaverSessions(db, deps, { workspaceIds })).toEqual({
      checked: 0,
      settled: 0,
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(await sweepWeaverSessions(db, deps, { quietMs: 0, workspaceIds })).toEqual({
      checked: 3,
      settled: 2,
    });
    // The right account was linked, the wrong one given back; B's grant was saved.
    expect((await listAccounts(a.scope, box)).map((x) => x.label)).toEqual(["Todos"]);
    expect(tokenA.connections).toEqual(new Set(["conn_todo"]));
    expect(await weaverConnected(b.scope)).toBe(true);
    // The one still waiting for its person stays as it is.
    expect((await c.scope.findById(schema.weaverSessions, pending.sessionId))!.status).toBe(
      "pending",
    );
    expect(await sweepWeaverSessions(db, { box, weaver: null })).toEqual({
      checked: 0,
      settled: 0,
    });
  });
});
