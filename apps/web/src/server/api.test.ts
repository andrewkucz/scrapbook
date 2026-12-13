import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { createAuth } from "@scrapbook/auth";
import type { ApiClient } from "@scrapbook/contract";
import { JobRuntime, systemJobs } from "@scrapbook/core";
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
const api = createApi({ db, auth, jobs });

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
    expect(ws.map((w) => w.key)).toEqual(["personal"]);
  });

  it("queues a job in the caller's workspace", async () => {
    const { jobId } = await client.system.ping({ message: "x" });
    const job = await client.system.job({ id: jobId });
    expect(job.state).toBe("created");
  });
});
