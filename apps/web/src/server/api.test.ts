import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { createAuth } from "@scrapbook/auth";
import type { ApiClient } from "@scrapbook/contract";
import { JobRuntime, SecretBox, systemJobs } from "@scrapbook/core";
import { FakeWeaver, fakeCapability, fakeConnection, fakeSite } from "@scrapbook/core/weaver-fake";
import { TEST_DATABASE_URL, createTestDb } from "@scrapbook/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { createApi } from "./api";
import { serveFile } from "./files";

const BASE = "http://localhost:3001";
const db = createTestDb();
const auth = createAuth(
  {
    BETTER_AUTH_URL: BASE,
    BETTER_AUTH_SECRET: "x".repeat(32),
    SIGNUP_ALLOWED_EMAILS: "*@test.local",
  },
  db,
);
const jobs = new JobRuntime(systemJobs, { connectionString: TEST_DATABASE_URL, work: false });
const box = new SecretBox(Buffer.alloc(32, 7).toString("base64"));
const filesDir = mkdtempSync(path.join(tmpdir(), "sb-api-files-"));
const services = {
  filesDir,
  db,
  auth,
  jobs,
  box,
  appUrl: "http://localhost:3000",
  llm: null,
  weaver: null,
  feedback: null,
};
const api = createApi(services);

let apiKey: string;

beforeAll(async () => {
  await jobs.start();
  const { user } = await auth.api.signUpEmail({
    body: { email: `api-${Date.now()}@test.local`, password: "password123", name: "Api" },
  });
  const created = await auth.api.createApiKey({ body: { userId: user.id, name: "test" } });
  apiKey = created.key;
});

afterAll(async () => {
  await jobs.stop();
  await db.$client.end();
  rmSync(filesDir, { recursive: true, force: true });
});

const rest = (path: string, init: RequestInit = {}) =>
  api.handleRest(new Request(`${BASE}/api/v1${path}`, init));

describe("sign-up allowlist", () => {
  it("rejects emails that aren't allowed", async () => {
    await expect(
      auth.api.signUpEmail({
        body: { email: "stranger@elsewhere.example", password: "password123", name: "No" },
      }),
    ).rejects.toThrow(/not open/);
  });
});

describe("REST /api/v1", () => {
  it("takes a multipart upload (curl, iOS) and serves it back to its owner", async () => {
    const body = new FormData();
    body.set("file", new File(["hello"], "note.txt", { type: "text/plain" }));
    const res = await rest("/files", { method: "POST", headers: { "x-api-key": apiKey }, body });
    expect(res.status).toBe(200);
    const file = await res.json();
    expect(file).toMatchObject({ name: "note.txt", contentType: "text/plain", size: 5 });
    const get = (headers: HeadersInit, id = file.id) =>
      serveFile(services, new Request(`${BASE}/api/files/${id}`, { headers }), id);
    const served = await get({ "x-api-key": apiKey });
    expect(await served.text()).toBe("hello");
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await get({})).status).toBe(401);
    expect((await get({ "x-api-key": apiKey }, "../secret")).status).toBe(404);
  });

  it("filters records from the query string", async () => {
    const list = async (query: string) => {
      const res = await rest(`/records?${query}`, { headers: { "x-api-key": apiKey } });
      return { status: res.status, body: await res.json() };
    };
    const filter = (op: string, value: string) =>
      `filters[0][field]=_title&filters[0][op]=${op}&filters[0][value]=${value}`;
    expect(await list(filter("contains", "no-such-title"))).toMatchObject({
      status: 200,
      body: { total: 0 },
    });
    expect(await list(filter("near", "1"))).toMatchObject({ status: 400 });
    expect(await list(filter("nope", "1"))).toMatchObject({ status: 400 });
  });

  it("authenticates an API key (curl-style)", async () => {
    const res = await rest("/me", { headers: { "x-api-key": apiKey } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.user.name).toBe("Api");
    expect(body.workspaces).toHaveLength(1);
    expect(body.currentWorkspaceId).toBe(body.workspaces[0].id);
  });

  it("reports the configured LLM and its model", async () => {
    const withAi = createApi({
      db,
      auth,
      jobs,
      box,
      appUrl: "http://localhost:3000",
      llm: { apiKey: "k", model: "test/classifier" },
      classifierModel: "test/classifier",
      weaver: null,
      feedback: null,
    });
    const res = await withAi.handleRest(
      new Request(`${BASE}/api/v1/me`, { headers: { "x-api-key": apiKey } }),
    );
    const body = await res.json();
    expect(body.ai).toEqual({ configured: true, model: "test/classifier" });
    expect(body.weaver).toEqual({ configured: false, url: null, connected: false });
  });

  it("pairs the workspace with Scrape Weaver and connects through it", async () => {
    const fake = new FakeWeaver(box);
    const withWeaver = createApi({
      db,
      auth,
      jobs,
      box,
      appUrl: "http://localhost:3000",
      llm: null,
      weaver: fake.server,
      feedback: null,
    });
    const call = async (path: string, init: RequestInit = {}) => {
      const res = await withWeaver.handleRest(
        new Request(`${BASE}/api/v1${path}`, {
          ...init,
          headers: { "x-api-key": apiKey, "content-type": "application/json" },
        }),
      );
      return { status: res.status, body: await res.json() };
    };
    const post = (path: string, body: unknown = {}) =>
      call(path, { method: "POST", body: JSON.stringify(body) });

    expect((await call("/me")).body.weaver).toEqual({
      configured: true,
      url: "https://weaver.test",
      connected: false,
    });
    expect((await call("/weaver")).body).toEqual({
      configured: true,
      url: "https://weaver.test",
      grant: null,
      session: null,
    });
    // Connecting accounts needs the workspace paired first, and says where.
    const unpaired = await post("/accounts/connect", { kind: "newSite" });
    expect(unpaired.status).toBe(409);
    expect(unpaired.body.message).toMatch(/Workspace settings/);

    const paired = await post("/weaver/pair");
    expect(paired.status).toBe(200);
    // Only what the person needs: no poll token, no Weaver session id.
    expect(Object.keys(paired.body).sort()).toEqual(["code", "expiresAt", "sessionId", "url"]);
    fake.approve(fake.latestSession()!.id);
    const status = await call(`/weaver?sessionId=${paired.body.sessionId}`);
    expect(status.body).toMatchObject({
      session: { status: "completed", purpose: "pair" },
      grant: { state: "connected", user: "ann@example.com" },
    });
    expect(JSON.stringify(status.body)).not.toMatch(/swk_|swp_/);
    expect((await call("/me")).body.weaver.connected).toBe(true);
    // The grant isn't an account here.
    expect((await call("/accounts")).body).toEqual([]);

    const started = await post("/accounts/connect", {
      kind: "newSite",
      startUrl: "https://shelf.example.com/",
    });
    expect(started.status).toBe(200);
    expect(fake.latestSession()!.want).toMatchObject({ kind: "site" });
    const cancelled = await post(`/weaver/sessions/${started.body.sessionId}/cancel`);
    expect(cancelled.body).toMatchObject({ status: "cancelled" });

    expect((await post("/weaver/disconnect")).status).toBe(200);
    expect(fake.latestToken()!.revoked).toBe(true);
    expect((await call("/me")).body.weaver.connected).toBe(false);

    // Without Weaver, pairing says what to set.
    const off = await rest("/weaver/pair", {
      method: "POST",
      headers: { "x-api-key": apiKey, "content-type": "application/json" },
      body: "{}",
    });
    expect(off.status).toBe(409);
    expect((await off.json()).message).toMatch(/SCRAPE_WEAVER_URL/);
  });

  it("says Scrape Weaver isn't set up, without failing, once SCRAPE_WEAVER_URL is gone", async () => {
    // A workspace that linked a website and its login while the server had Weaver.
    const fake = new FakeWeaver(box);
    fake.addSite(
      fakeSite({
        id: "site_1",
        slug: "shelf",
        name: "Shelf",
        capabilities: [fakeCapability({ key: "books", name: "List books" })],
      }),
    );
    fake.addConnection(
      fakeConnection({
        id: "conn_1",
        label: "Ann",
        site: { id: "site_1", slug: "shelf", name: "Shelf" },
      }),
    );
    const withWeaver = createApi({
      db,
      auth,
      jobs,
      box,
      appUrl: "http://localhost:3000",
      llm: null,
      weaver: fake.server,
      feedback: null,
    });
    const ws = await (
      await rest("/workspaces", {
        method: "POST",
        headers: { "x-api-key": apiKey, "content-type": "application/json" },
        body: JSON.stringify({ name: "Weaver gone" }),
      })
    ).json();
    const headers = {
      "x-api-key": apiKey,
      "x-workspace-id": ws.id,
      "content-type": "application/json",
    };
    const via =
      (handle: (r: Request) => Promise<Response>) =>
      async (path: string, init: RequestInit = {}) => {
        const res = await handle(new Request(`${BASE}/api/v1${path}`, { ...init, headers }));
        return { status: res.status, body: await res.json() };
      };
    const before = via((r) => withWeaver.handleRest(r));
    const paired = await before("/weaver/pair", { method: "POST", body: "{}" });
    fake.approve(fake.latestSession()!.id);
    await before(`/weaver?sessionId=${paired.body.sessionId}`);
    const added = await before("/accounts/connect", {
      method: "POST",
      body: JSON.stringify({ kind: "newSite" }),
    });
    fake.approve(fake.latestSession()!.id, ["conn_1"]);
    const linked = await before(`/accounts/connect/${added.body.sessionId}`);
    expect(linked.body).toMatchObject({ status: "completed", siteId: expect.any(String) });
    const siteId: string = linked.body.siteId;
    const accountId: string = linked.body.accounts[0].id;

    // The same workspace on a server without SCRAPE_WEAVER_URL.
    const call = via((r) => api.handleRest(r));
    expect((await call("/me")).body.weaver).toEqual({
      configured: false,
      url: null,
      connected: false,
    });
    expect((await call("/weaver")).body).toEqual({
      configured: false,
      url: null,
      grant: null,
      session: null,
    });
    // Lists and pages load, and say why Weaver's side is missing.
    const sites = await call("/sites");
    expect(sites.status).toBe(200);
    expect(sites.body).toMatchObject([
      { id: siteId, live: null, weaverError: expect.stringContaining("SCRAPE_WEAVER_URL") },
    ]);
    const site = await call(`/sites/${siteId}`);
    expect(site.status).toBe(200);
    expect(site.body.weaverError).toMatch(/SCRAPE_WEAVER_URL/);
    for (const path of ["/accounts", "/connectors", "/destinations", "/map"]) {
      expect((await call(path)).status, path).toBe(200);
    }
    expect((await call("/accounts")).body).toMatchObject([
      { id: accountId, credentialType: "weaver" },
    ]);
    // Anything that needs Weaver is a 409 that names the setting, never a 500.
    const needsWeaver: Array<[string, RequestInit?]> = [
      [`/sites/${siteId}/connections`],
      [`/sites/${siteId}/capabilities`],
      [`/connectors/${siteId}/actions`],
      ["/weaver/pair", { method: "POST", body: "{}" }],
      ["/accounts/connect", { method: "POST", body: JSON.stringify({ kind: "newSite" }) }],
      [
        "/accounts/connect",
        { method: "POST", body: JSON.stringify({ kind: "repair", accountId }) },
      ],
    ];
    for (const [path, init] of needsWeaver) {
      const res = await call(path, init);
      expect(res.status, path).toBe(409);
      expect(res.body.message, path).toMatch(/SCRAPE_WEAVER_URL/);
    }
  });

  it("rejects missing and invalid keys with 401", async () => {
    expect((await rest("/me")).status).toBe(401);
    expect((await rest("/me", { headers: { "x-api-key": "sb_invalid" } })).status).toBe(401);
  });

  it("rejects a workspace the caller doesn't own", async () => {
    const res = await rest("/me", {
      headers: { "x-api-key": apiKey, "x-workspace-id": "00000000-0000-7000-8000-000000000009" },
    });
    expect(res.status).toBe(404);
  });

  it("serves the OpenAPI spec with every contract route", async () => {
    const res = await rest("/openapi.json");
    expect(res.status).toBe(200);
    const spec = await res.json();
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining([
        "/health",
        "/me",
        "/workspaces",
        "/system/ping",
        "/system/jobs/{id}",
      ]),
    );
    expect(spec.components.securitySchemes.apiKey).toMatchObject({
      in: "header",
      name: "x-api-key",
    });
  });
});

describe("workspaces over REST", () => {
  const json = (body: unknown) => JSON.stringify(body);
  const call = (path: string, init: RequestInit & { ws?: string } = {}) =>
    rest(path, {
      ...init,
      headers: {
        "x-api-key": apiKey,
        "content-type": "application/json",
        ...(init.ws ? { "x-workspace-id": init.ws } : {}),
        ...(init.headers as Record<string, string>),
      },
    });

  it("scopes types to the workspace picked by header or cookie", async () => {
    const created = await call("/workspaces", {
      method: "POST",
      body: json({ name: "Second space" }),
    });
    expect(created.status).toBe(200);
    const second = await created.json();
    expect(second.key).toBe("second_space");

    const t = await call("/types", {
      method: "POST",
      ws: second.id,
      body: json({
        name: "Only here",
        fields: [{ id: "a", key: "title", name: "Title", kind: "text" }],
      }),
    });
    expect(t.status).toBe(200);
    expect((await t.json()).sqlView).toBe("ws_second_space.only_here");

    const inDefault = await (await call("/types")).json();
    expect(inDefault.map((x: { key: string }) => x.key)).not.toContain("only_here");
    const viaCookie = await (
      await call("/types", { headers: { cookie: `sb_ws=${second.id}` } })
    ).json();
    expect(viaCookie.map((x: { key: string }) => x.key)).toEqual(["only_here"]);
    // A stale cookie falls back to the default workspace instead of failing.
    const stale = await call("/types", {
      headers: { cookie: "sb_ws=00000000-0000-7000-8000-000000000000" },
    });
    expect(stale.status).toBe(200);
  });

  it("maps domain errors to HTTP statuses", async () => {
    expect((await call("/records/00000000-0000-7000-8000-000000000000")).status).toBe(404);
    const dupe = await call("/types", { method: "POST", body: json({ name: "Twice" }) });
    expect(dupe.status).toBe(200);
    expect((await call("/types", { method: "POST", body: json({ name: "Twice" }) })).status).toBe(
      409,
    );
    const badField = await call("/types", {
      method: "POST",
      body: json({ name: "Bad", fields: [{ id: "a", key: "Not A Key", name: "x", kind: "text" }] }),
    });
    expect(badField.status).toBe(400);
  });
});

describe("RPC /api/rpc", () => {
  const client: ApiClient = createORPCClient(
    new RPCLink({
      url: `${BASE}/api/rpc`,
      headers: () => ({ "x-api-key": apiKey }),
      fetch: (request) => api.handleRpc(request as Request),
    }),
  );

  it("calls an authenticated procedure through the typed client", async () => {
    const me = await client.me.get();
    expect(me.user.name).toBe("Api");
    const ws = await client.workspaces.list();
    expect(ws.map((w) => w.name)).toContain("Personal");
  });

  it("queues a job in the caller's workspace", async () => {
    const { jobId } = await client.system.ping({ message: "x" });
    const job = await client.system.job({ id: jobId });
    expect(job.state).toBe("created");
  });
});

/** Every inbox/automation procedure's output must pass the contract's validation. */
describe("Phase 3–5 procedures through the contract", () => {
  const client: ApiClient = createORPCClient(
    new RPCLink({
      url: `${BASE}/api/rpc`,
      headers: () => ({ "x-api-key": apiKey }),
      fetch: (request) => api.handleRpc(request as Request),
    }),
  );

  it("captures, lists and reports on the inbox", async () => {
    expect((await client.me.get()).ai).toEqual({ configured: false, model: expect.any(String) });
    expect(await client.routes.addStarter()).toEqual({ routes: 6, rules: 4 });
    const routes = await client.routes.list();
    expect(routes.find((r) => r.isGroup)?.label).toBe("Media");
    // The map shows the starter routes and the rules that pick them.
    const map = await client.map.get();
    expect(map.nodes.filter((n) => n.kind === "route")).toHaveLength(6);
    expect(map.edges.filter((e) => e.kind === "rule-route").length).toBeGreaterThanOrEqual(4);
    const item = await client.inbox.capture({ text: "see https://example.com/a?utm_source=x" });
    // This test runtime has no inbox worker queue: capture still succeeds (into triage).
    expect(item).toMatchObject({ normalizedUrl: "https://example.com/a" });
    expect(["new", "triage"]).toContain(item.status);
    expect((await client.inbox.list({ status: "open" })).items.map((i) => i.id)).toContain(item.id);
    await client.inbox.stats();
    await client.inbox.sightings({ id: item.id });
    await client.rules.list();
    await client.rules.suggestions();
    await client.decisions.list({});
    await client.evals.list();
    const saved = await client.inbox.decide({ id: item.id, decision: { kind: "save" } });
    expect(saved.status).toBe("done");
  });

  it("sets up a signed webhook, a trigger and copy-as-curl", async () => {
    const connector = await client.connectors.create({
      name: "Api hook",
      kind: "webhook",
      webhookUrl: "https://hooks.example/in",
    });
    expect(connector.kind).toBe("webhook");
    const account = await client.accounts.create({
      provider: connector.provider,
      label: "Signing",
      credential: { type: "hmac", secret: "0123456789abcdef0123" },
    });
    expect(account.credentialType).toBe("hmac");
    expect((await client.accounts.list({})).map((a) => a.id)).toContain(account.id);
    const type = await client.types.create({
      name: "Api tasks",
      fields: [{ key: "title", name: "Title", kind: "text" }],
    });
    const dest = await client.destinations.create({
      name: "Api hook send",
      actionId: `webhook:${connector.provider}:send`,
      accountId: account.id,
      mapping: `{"title": record.title}`,
    });
    const trigger = await client.triggers.create({
      name: "Any title",
      typeId: type.id,
      condition: "$exists(record.title)",
      destinationId: dest.id,
    });
    expect((await client.triggers.list({})).map((t) => t.id)).toContain(trigger.id);
    const record = await client.records.create({ typeId: type.id, data: { title: "Hi" } });
    const out = await client.destinations.curl({ id: dest.id, recordId: record.id });
    expect(out.curl).toContain("sha256=$SIGNATURE");
    const runs = await client.runs.list({ recordId: record.id });
    expect(runs.items[0]?.trigger.via).toMatchObject({ kind: "trigger", id: trigger.id });
  });
});

describe("feedback", () => {
  const body = JSON.stringify({
    message: "The button is too small",
    context: { routeIds: ["/_auth/dashboard"], pathname: "/dashboard" },
  });

  it("explains when no GitHub token is configured", async () => {
    const res = await rest("/feedback", {
      method: "POST",
      headers: { "x-api-key": apiKey, "content-type": "application/json" },
      body,
    });
    expect(res.status).toBe(412);
    expect((await res.json()).message).toMatch(/GITHUB_FEEDBACK_TOKEN/);
  });

  it("files an issue when configured, and needs a signed-in user", async () => {
    let sent: { title: string; body: string } | undefined;
    const withFeedback = createApi({
      db,
      auth,
      jobs,
      box,
      appUrl: "http://localhost:3000",
      llm: null,
      weaver: null,
      feedback: {
        token: "tok",
        repo: "o/r",
        fetch: (async (_url: string, init: RequestInit) => {
          sent = JSON.parse(init.body as string);
          return Response.json({ number: 7, html_url: "https://github.com/o/r/issues/7" });
        }) as typeof fetch,
      },
    });
    const post = (headers: Record<string, string>) =>
      withFeedback.handleRest(
        new Request(`${BASE}/api/v1/feedback`, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body,
        }),
      );
    expect((await post({})).status).toBe(401);
    const res = await post({ "x-api-key": apiKey });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ number: 7, url: "https://github.com/o/r/issues/7" });
    expect(sent?.title).toBe("The button is too small");
    // The repo is public: the issue never names the user.
    expect(sent?.body).not.toContain("@test.local");
  });
});
