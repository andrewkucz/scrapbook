import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { createAuth } from "@scrapbook/auth";
import type { ApiClient } from "@scrapbook/contract";
import { JobRuntime, SecretBox, systemJobs } from "@scrapbook/core";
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
const api = createApi({ db, auth, jobs, box, appUrl: "http://localhost:3000" });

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
