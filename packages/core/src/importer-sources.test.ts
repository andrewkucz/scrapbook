/**
 * JSON and API importer sources: rows picked by JSONata, API fetches with an account's
 * credential, scheduled re-runs. No live calls.
 */
import { createTestDb } from "@scrapbook/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { createAccount } from "./accounts";
import { ValidationError } from "./errors";
import {
  createImporter,
  importDue,
  inspectImportFile,
  listImportRuns,
  previewImport,
  runScheduledImports,
  startImport,
} from "./importers";
import { listRecords } from "./records";
import { WorkspaceScope } from "./scope";
import { SecretBox } from "./secrets";
import { createTestUser } from "./test-helpers";
import { createType } from "./types";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

const box = new SecretBox(Buffer.alloc(32, 6).toString("base64"));
const API = "https://api.example.test/v1/items";

describe("importer sources", () => {
  let scope: WorkspaceScope;
  let typeId: string;
  let accountId: string;
  const calls: { url: string; auth: string | null }[] = [];
  let payload: unknown;
  const fetch = async (input: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({ url: input, auth: headers.get("authorization") });
    if (headers.get("authorization") !== "Bearer api-fixture-token") {
      return new Response("nope", { status: 401 });
    }
    return new Response(JSON.stringify(payload), { status: 200 });
  };

  beforeAll(async () => {
    const user = await createTestUser(db);
    const ws = await createWorkspace(db, user.id, { key: "imp_sources", name: "Sources" });
    scope = new WorkspaceScope(db, ws.id);
    typeId = (
      await createType(scope, ws, {
        name: "Items",
        fields: [
          { key: "name", name: "Name", kind: "text", options: {} },
          { key: "score", name: "Score", kind: "number", options: {} },
          {
            key: "tags",
            name: "Tags",
            kind: "multiSelect",
            options: {
              choices: [
                { key: "red", label: "Red" },
                { key: "blue", label: "Blue" },
              ],
            },
          },
          { key: "ref", name: "Ref", kind: "externalRef", options: { provider: "api" } },
        ],
      })
    ).id;
    accountId = (
      await createAccount(scope, box, {
        provider: "api",
        label: "Token",
        credential: { type: "bearer", token: "api-fixture-token" },
      })
    ).id;
  });

  it("reads JSON files, finding the rows itself or through an expression", async () => {
    const file = JSON.stringify({
      meta: { page: 1 },
      results: [
        { name: "One", score: 3, tags: ["Red"] },
        { name: "Two", score: "4.5", extra: { a: 1 } },
      ],
    });
    const found = await inspectImportFile(scope, { typeId, format: "json", file });
    expect(found.headers).toEqual(["name", "score", "tags", "extra"]);
    expect(found.rows).toBe(2);
    expect(found.sample[1]).toMatchObject({ extra: { a: 1 } });
    expect(found.suggestedMapping).toContain('"score": row.score');

    const preview = await previewImport(scope, {
      typeId,
      format: "json",
      rows: `results[name = "Two"]`,
      mapping: `{"name": row.name, "score": row.score}`,
      file,
    });
    expect(preview.total).toBe(1);
    expect(preview.rows[0]).toMatchObject({ action: "create", data: { name: "Two", score: 4.5 } });

    await expect(
      inspectImportFile(scope, { typeId, format: "json", file: '{"a": 1}' }),
    ).rejects.toThrow("rows expression");
    await expect(inspectImportFile(scope, { typeId, format: "json", file: "{" })).rejects.toThrow(
      ValidationError,
    );
  });

  it("fetches an API with the account's token and re-runs as updates", async () => {
    payload = {
      data: {
        items: [
          { id: "a1", title: "Alpha", rating: 2, labels: ["Blue"] },
          { id: "b2", title: "Beta", rating: 5, labels: [] },
        ],
      },
    };
    await expect(
      createImporter(scope, { name: "x", typeId, format: "api", mapping: "{}" }),
    ).rejects.toThrow("needs a URL");
    const importer = await createImporter(scope, {
      name: "Items API",
      typeId,
      format: "api",
      source: { url: API },
      accountId,
      rows: "data.items",
      mapping: `{"name": row.title, "score": row.rating, "tags": row.labels, "ref": {"provider": "api", "id": row.id}}`,
      matchField: "ref",
      schedule: "hourly",
    });
    expect(importer).toMatchObject({ format: "api", schedule: "hourly", rows: "data.items" });

    const first = await startImport(scope, { id: importer.id }, { box, fetch });
    expect(first).toMatchObject({ status: "done", created: 2, filename: API });
    expect(calls.at(-1)).toEqual({ url: API, auth: "Bearer api-fixture-token" });
    const { items } = await listRecords(scope, { typeId, sort: "_title", dir: "asc" });
    expect(items.map((r) => [r.title, r.data.tags])).toEqual([
      ["Alpha", ["blue"]],
      ["Beta", undefined],
    ]);

    payload = { data: { items: [{ id: "a1", title: "Alpha", rating: 3, labels: ["Blue"] }] } };
    const second = await startImport(scope, { id: importer.id }, { box, fetch });
    expect(second).toMatchObject({ created: 0, updated: 1 });

    // Scheduled: due after its period, not before.
    const now = new Date(Date.now() + 2 * 3_600_000);
    expect(await runScheduledImports(db, { box, fetch }, now)).toEqual({ started: 1, failed: 0 });
    // The run just made counts as this hour's.
    expect(await runScheduledImports(db, { box, fetch })).toEqual({ started: 0, failed: 0 });

    // A source that refuses shows up as a failed run.
    const broken = await createImporter(scope, {
      name: "No token",
      typeId,
      format: "api",
      source: { url: API },
      mapping: "{}",
      schedule: "daily",
    });
    expect(await runScheduledImports(db, { box, fetch })).toEqual({ started: 0, failed: 1 });
    const [run] = await listImportRuns(scope, broken.id);
    expect(run).toMatchObject({ status: "failed" });
    expect(run!.error).toContain("answered 401");
  });

  it("knows when a schedule is due", () => {
    const now = new Date("2026-03-01T12:00:00Z");
    expect(importDue("off", null, now)).toBe(false);
    expect(importDue("hourly", null, now)).toBe(true);
    expect(importDue("hourly", new Date("2026-03-01T11:30:00Z"), now)).toBe(false);
    expect(importDue("hourly", new Date("2026-03-01T11:00:00Z"), now)).toBe(true);
    expect(importDue("daily", new Date("2026-03-01T00:00:00Z"), now)).toBe(false);
    expect(importDue("daily", new Date("2026-02-28T12:00:00Z"), now)).toBe(true);
  });
});
