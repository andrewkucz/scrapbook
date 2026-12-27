import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { createAuth } from "@scrapbook/auth";
import type { ApiClient } from "@scrapbook/contract";
import { JobRuntime, SecretBox, createWeaver, systemJobs } from "@scrapbook/core";
import { TEST_DATABASE_URL, createTestDb } from "@scrapbook/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { createApi } from "./api";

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
const api = createApi({
  db,
  auth,
  jobs,
  box,
  appUrl: "http://localhost:3000",
  llm: null,
  weaver: null,
  feedback: null,
});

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
    expect(body.weaver).toEqual({ configured: false, url: null });
  });

  it("reaches Scrape Weaver for websites, and passes its errors on as the API's own", async () => {
    const asked: string[] = [];
    const weaver = createWeaver({
      url: "https://weaver.test",
      token: "swk_test",
      fetch: async (url, init) => {
        asked.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
        if (new URL(url).pathname === "/api/v1/sites") return Response.json({ sites: [] });
        return Response.json(
          { error: { code: "NOT_FOUND", message: "Site not found" } },
          { status: 404 },
        );
      },
    });
    const withWeaver = createApi({
      db,
      auth,
      jobs,
      box,
      appUrl: "http://localhost:3000",
      llm: null,
      weaver,
      feedback: null,
    });
    const call = (path: string, init: RequestInit = {}) =>
      withWeaver.handleRest(
        new Request(`${BASE}/api/v1${path}`, {
          ...init,
          headers: { "x-api-key": apiKey, "content-type": "application/json" },
        }),
      );
    expect((await (await call("/me")).json()).weaver).toEqual({
      configured: true,
      url: "https://weaver.test",
    });
    expect(await (await call("/sites/available")).json()).toEqual({
      configured: true,
      url: "https://weaver.test",
      sites: [],
    });
    const missing = await call("/sites", {
      method: "POST",
      body: JSON.stringify({ weaverSite: "nope" }),
    });
    expect(missing.status).toBe(404);
    expect((await missing.json()).message).toBe("Site not found");
    expect(asked).toEqual(["GET /api/v1/sites", "GET /api/v1/sites/nope"]);

    // Without Weaver, linking says what to set.
    const off = await rest("/sites", {
      method: "POST",
      headers: { "x-api-key": apiKey, "content-type": "application/json" },
      body: JSON.stringify({ weaverSite: "nope" }),
    });
    expect(off.status).toBe(409);
    expect((await off.json()).message).toMatch(/SCRAPE_WEAVER_URL/);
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
