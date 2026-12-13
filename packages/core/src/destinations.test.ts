import { readFileSync } from "node:fs";

import { schema } from "@scrapbook/db";
import { TEST_DATABASE_URL, createTestDb } from "@scrapbook/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { AccountCredentialResolver, createAccount, deleteAccount, listAccounts } from "./accounts";
import { createConnector, listConnectors, reloadConnector } from "./connectors";
import {
  type DestinationDeps,
  createDestination,
  destinationSendJob,
  getRun,
  listDestinations,
  listRuns,
  previewMapping,
  retryRun,
  sendToDestination,
} from "./destinations";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { JobRuntime } from "./jobs";
import { createRecord, getRecord } from "./records";
import { WorkspaceScope } from "./scope";
import { SecretBox } from "./secrets";
import { createTestUser } from "./test-helpers";
import { createType } from "./types";
import { type Workspace, createWorkspace } from "./workspaces";

// Saved copy of Recitree's OpenAPI spec; no test calls a live API.
const spec = JSON.parse(
  readFileSync(
    new URL("../../connectors/src/fixtures/recitree-openapi.json", import.meta.url),
    "utf8",
  ),
) as Record<string, unknown>;
const IMPORT_URL = "openapi:recitree:recipes.importUrl";

const db = createTestDb();
const box = new SecretBox(Buffer.alloc(32, 1).toString("base64"));
afterAll(() => db.$client.end());

/** A fake upstream: answers from a queue of statuses and records every request. */
function fakeApi() {
  const calls: { url: string; headers: Headers; body: unknown }[] = [];
  const queue: number[] = [];
  let next = 1;
  const fetch = (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    calls.push({
      url: input instanceof Request ? input.url : String(input as string | URL),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const status = queue.shift() ?? 201;
    const body = status < 300 ? { id: `item-${next++}` } : { message: `status ${status}` };
    return new Response(JSON.stringify(body), { status });
  }) as typeof globalThis.fetch;
  return { fetch, calls, queue };
}

type Ctx = { ws: Workspace; scope: WorkspaceScope };
async function newWorkspace(key: string): Promise<Ctx> {
  const user = await createTestUser(db);
  const ws = await createWorkspace(db, user.id, { key, name: key });
  return { ws, scope: new WorkspaceScope(db, ws.id) };
}

describe("connectors, accounts and destinations", () => {
  let c: Ctx;
  let other: Ctx;
  let accountId: string;
  let destinationId: string;
  let recordId: string;
  const api = fakeApi();
  const deps: DestinationDeps = { box, fetch: api.fetch };

  beforeAll(async () => {
    c = await newWorkspace("dest_a");
    other = await newWorkspace("dest_b");
    await createConnector(c.scope, { name: "Recitree", spec });
    const account = await createAccount(c.scope, box, {
      provider: "recitree",
      label: "Mine",
      credential: { type: "apiKey", in: "header", name: "x-api-key", value: "secret-key-1234" },
    });
    accountId = account.id;
    const type = await createType(c.scope, c.ws, {
      name: "Saved pages",
      fields: [
        { key: "name", name: "Name", kind: "text", options: {} },
        { key: "link", name: "Link", kind: "url", options: {} },
      ],
    });
    recordId = (
      await createRecord(c.scope, {
        typeId: type.id,
        data: { name: "A page", link: "https://example.com/page" },
      })
    ).id;
    destinationId = (
      await createDestination(c.scope, {
        name: "Import into Recitree",
        actionId: IMPORT_URL,
        accountId,
        mapping: `{"url": url}`,
        resultMap: `{"id": output.id, "url": "https://app.example/items/" & output.id}`,
      })
    ).id;
  });

  it("loads the spec and lists its actions", async () => {
    const [connector] = await listConnectors(c.scope);
    expect(connector).toMatchObject({
      provider: "recitree",
      specTitle: "Recitree API",
      effectiveBaseUrl: "https://recitree.akucz.com/api",
      accountCount: 1,
      destinationCount: 1,
    });
    expect(connector!.actionCount).toBeGreaterThan(50);
    expect(connector!.securitySchemes.map((s) => s.name)).toContain("apiKey");
  });

  it("encrypts credentials and never returns them", async () => {
    const [row] = await c.scope.findMany(schema.accounts);
    expect(row!.credentials).not.toContain("secret-key-1234");
    const [account] = await listAccounts(c.scope, box);
    expect(account!.hint).toBe("x-api-key (header): ••••1234");
    expect(JSON.stringify(account)).not.toContain("secret-key-1234");
    expect(
      await new AccountCredentialResolver(c.scope, box).resolve({
        workspaceId: c.ws.id,
        provider: "recitree",
        accountId,
      }),
    ).toEqual({ type: "apiKey", in: "header", name: "x-api-key", value: "secret-key-1234" });
  });

  it("keeps connectors, accounts and credentials inside their workspace", async () => {
    expect(await listConnectors(other.scope)).toEqual([]);
    expect(await listAccounts(other.scope, box)).toEqual([]);
    expect(await listDestinations(other.scope)).toEqual([]);
    const resolver = new AccountCredentialResolver(other.scope, box);
    await expect(
      resolver.resolve({ workspaceId: other.ws.id, provider: "recitree", accountId }),
    ).rejects.toThrow(NotFoundError);
    await expect(
      resolver.resolve({ workspaceId: c.ws.id, provider: "recitree", accountId }),
    ).rejects.toThrow(NotFoundError);
    await expect(
      sendToDestination(other.scope, { id: destinationId, url: "https://example.com" }, deps),
    ).rejects.toThrow(NotFoundError);
  });

  it("validates destinations on save", async () => {
    const base = { name: "X", actionId: IMPORT_URL, mapping: `{"url": url}` };
    await expect(createDestination(c.scope, { ...base, mapping: `{"url": }` })).rejects.toThrow(
      /isn't valid JSONata/,
    );
    await expect(
      createDestination(c.scope, { ...base, actionId: "openapi:recitree:nope" }),
    ).rejects.toThrow(ValidationError);
    const elsewhere = await createAccount(c.scope, box, {
      provider: "other",
      label: "Other",
      credential: { type: "bearer", token: "t" },
    });
    await expect(createDestination(c.scope, { ...base, accountId: elsewhere.id })).rejects.toThrow(
      /is for other/,
    );
    await expect(deleteAccount(c.scope, accountId)).rejects.toThrow(ConflictError);
  });

  it("previews a mapping against a record without calling anything", async () => {
    const before = api.calls.length;
    const preview = await previewMapping(c.scope, {
      actionId: IMPORT_URL,
      mapping: `{"url": url, "folderId": null}`,
      recordId,
    });
    expect(preview).toMatchObject({
      ok: true,
      input: { url: "https://example.com/page", folderId: null },
      context: { url: "https://example.com/page", record: { title: "A page" } },
    });
    const bad = await previewMapping(c.scope, { actionId: IMPORT_URL, mapping: `{}`, url: null });
    expect(bad).toMatchObject({ ok: false, issues: [{ path: "url", message: "is required" }] });
    expect(api.calls.length).toBe(before);
  });

  it("sends a record, links the created item back, and logs the run", async () => {
    const run = await sendToDestination(c.scope, { id: destinationId, recordId }, deps);
    expect(run).toMatchObject({
      status: "succeeded",
      attempts: 1,
      input: { url: "https://example.com/page" },
      ref: { id: expect.stringMatching(/^item-/), url: expect.stringContaining("app.example") },
      trigger: { kind: "record" },
      recordTitle: "A page",
      destinationName: "Import into Recitree",
    });
    const call = api.calls.at(-1)!;
    expect(call.url).toBe("https://recitree.akucz.com/api/recipes/import-url");
    expect(call.headers.get("x-api-key")).toBe("secret-key-1234");
    const record = await getRecord(c.scope, recordId);
    expect(record.externalRefs).toEqual([
      { provider: "recitree", externalId: run.ref!.id, url: run.ref!.url, origin: "action" },
    ]);
  });

  it("sends a bare URL", async () => {
    const run = await sendToDestination(
      c.scope,
      { id: destinationId, url: "https://example.com/other" },
      deps,
    );
    expect(run).toMatchObject({ status: "succeeded", trigger: { kind: "url" }, recordId: null });
    expect(api.calls.at(-1)!.body).toEqual({ url: "https://example.com/other" });
  });

  it("fails without retrying on a client error, and can be retried by hand", async () => {
    api.queue.push(422);
    const run = await sendToDestination(
      c.scope,
      { id: destinationId, url: "https://x.test" },
      deps,
    );
    expect(run).toMatchObject({ status: "failed", attempts: 1, httpStatus: 422 });
    expect(run.error).toBe("422 status 422");
    const retried = await retryRun(c.scope, run.id, deps);
    expect(retried).toMatchObject({ status: "succeeded", attempts: 1, maxAttempts: 4 });
    expect(retried.log.map((l) => l.message)).toContain("Retried by hand");
  });

  it("retries server errors and gives up after the last attempt", async () => {
    api.queue.push(503, 503, 503, 503);
    const run = await sendToDestination(
      c.scope,
      { id: destinationId, url: "https://y.test" },
      deps,
    );
    expect(run).toMatchObject({ status: "failed", attempts: 4, httpStatus: 503 });
    expect(run.log.filter((l) => l.message.startsWith("Will retry"))).toHaveLength(3);
  });

  it("reports connector health from recent runs", async () => {
    const [connector] = await listConnectors(c.scope);
    expect(connector!.health).toMatchObject({
      status: "failing",
      succeeded: 3,
      failed: 1,
      lastError: "503 status 503",
    });
    const failed = await listRuns(c.scope, { status: "failed" });
    expect(failed.total).toBe(1);
  });

  it("keeps the cached spec when a reload fails", async () => {
    const failing = (async () => new Response("down", { status: 502 })) as typeof fetch;
    await db
      .update(schema.connectors)
      .set({ config: { specUrl: "https://specs.test/openapi.json" } })
      .where(eq(schema.connectors.workspaceId, c.ws.id));
    const [connector] = await listConnectors(c.scope);
    const reloaded = await reloadConnector(c.scope, connector!.id, { fetch: failing });
    expect(reloaded.specError).toMatch(/HTTP 502/);
    expect(reloaded.actionCount).toBe(connector!.actionCount);
  });

  it("runs sends as pg-boss jobs, retrying with backoff", async () => {
    const runtime = new JobRuntime(
      [destinationSendJob((id) => new WorkspaceScope(db, id), deps, { retryDelay: 1 })],
      { connectionString: TEST_DATABASE_URL },
    );
    await runtime.start();
    try {
      api.queue.push(503);
      const queued = await sendToDestination(
        c.scope,
        { id: destinationId, url: "https://z.test" },
        { ...deps, jobs: runtime },
      );
      expect(queued.jobId).toBeTruthy();
      const deadline = Date.now() + 25_000;
      let run = queued;
      while (Date.now() < deadline && run.status !== "succeeded" && run.status !== "failed") {
        await new Promise((r) => setTimeout(r, 250));
        run = await getRun(c.scope, queued.id);
      }
      expect(run).toMatchObject({ status: "succeeded", attempts: 2 });
    } finally {
      await runtime.stop();
    }
  });
});
