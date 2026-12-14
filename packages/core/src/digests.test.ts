/**
 * Digests: tiles rendered to Markdown + JSON on a schedule, sent through a webhook
 * destination as an ordinary run. No live calls.
 */
import { createTestDb } from "@scrapbook/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { createConnector, listConnectorActions } from "./connectors";
import { createTile } from "./dashboard";
import { type DestinationDeps, createDestination, getRun } from "./destinations";
import {
  createDigest,
  digestDue,
  listDigests,
  localClock,
  previewDigest,
  renderDigest,
  runDueDigests,
  sendDigest,
  updateDigest,
} from "./digests";
import { ValidationError } from "./errors";
import { createRecord } from "./records";
import { WorkspaceScope } from "./scope";
import { SecretBox } from "./secrets";
import { createTestUser } from "./test-helpers";
import { createType } from "./types";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

const HOOK = "https://digest.example/hook";

describe("digests", () => {
  let scope: WorkspaceScope;
  let destinationId: string;
  let typeId: string;
  const deliveries: unknown[] = [];
  const deps: DestinationDeps = {
    box: new SecretBox(Buffer.alloc(32, 4).toString("base64")),
    fetch: (async (_input: unknown, init?: RequestInit) => {
      deliveries.push(JSON.parse(init?.body as string));
      return new Response("{}", { status: 200 });
    }) as typeof globalThis.fetch,
  };

  beforeAll(async () => {
    const user = await createTestUser(db);
    const ws = await createWorkspace(db, user.id, { key: "digest_main", name: "Digest" });
    scope = new WorkspaceScope(db, ws.id);
    const connector = await createConnector(scope, {
      name: "Notify",
      kind: "webhook",
      webhookUrl: HOOK,
    });
    const [action] = await listConnectorActions(scope, connector.id);
    destinationId = (
      await createDestination(scope, {
        name: "Notify me",
        actionId: action!.id,
        mapping: `{"title": digest.name & " " & digest.date, "body": digest.text}`,
        requireApproval: false,
      })
    ).id;
    typeId = (
      await createType(scope, ws, {
        name: "Tasks",
        fields: [
          { key: "name", name: "Name", kind: "text", options: {} },
          { key: "due", name: "Due", kind: "date", options: {} },
        ],
      })
    ).id;
  });

  it("knows the local hour and when a digest is due", () => {
    const now = new Date("2026-03-09T16:10:00Z"); // Monday
    expect(localClock(now, "UTC")).toEqual({ hour: 16, weekday: 1 });
    expect(localClock(now, "Pacific/Auckland")).toEqual({ hour: 5, weekday: 2 });
    const base = {
      enabled: true,
      schedule: "daily",
      hour: 16,
      weekday: 1,
      timeZone: "UTC",
      lastSentAt: null,
    };
    expect(digestDue(base, now)).toBe(true);
    expect(digestDue({ ...base, hour: 8 }, now)).toBe(false);
    expect(digestDue({ ...base, schedule: "weekly", weekday: 3 }, now)).toBe(false);
    expect(digestDue({ ...base, lastSentAt: new Date("2026-03-09T16:05:00Z") }, now)).toBe(false);
    expect(digestDue({ ...base, lastSentAt: new Date("2026-03-08T16:05:00Z") }, now)).toBe(true);
    expect(digestDue({ ...base, enabled: false }, now)).toBe(false);
  });

  it("renders tiles to Markdown and sends through the destination", async () => {
    const due = await createTile(scope, {
      name: "Due",
      kind: "records",
      config: { typeId, filter: "record.data.due <= today", template: "record.data.due" },
    });
    await createTile(scope, { name: "Inbox", kind: "inbox", config: {} });
    await expect(
      createDigest(scope, { name: "Morning", destinationId, timeZone: "Mars/Base" }),
    ).rejects.toThrow(ValidationError);
    const digest = await createDigest(scope, {
      name: "Morning",
      destinationId,
      tileIds: [due.id],
      hour: 7,
    });
    expect(digest).toMatchObject({ destinationName: "Notify me", schedule: "daily", hour: 7 });

    const now = new Date("2026-03-09T07:30:00Z");
    const empty = await renderDigest(scope, { ...digest, lastSentAt: null } as never, now);
    expect(empty.empty).toBe(true);
    expect(empty.text).toBe("# Morning — 2026-03-09\n\n## Due (0)\nNothing.\n");

    // Nothing due: the scheduled run skips it, and doesn't try again within the period.
    expect(await runDueDigests(db, deps, now)).toEqual({ sent: 0, skipped: 1 });
    expect(await runDueDigests(db, deps, new Date("2026-03-09T07:50:00Z"))).toEqual({
      sent: 0,
      skipped: 0,
    });
    expect(deliveries).toEqual([]);

    await createRecord(scope, { typeId, data: { name: "Renew", due: "2026-03-08" } });
    await createRecord(scope, { typeId, data: { name: "Later", due: "2099-04-01" } });
    const preview = await previewDigest(scope, digest.id, deps);
    expect(preview.issues).toEqual([]);
    expect(preview.payload.tiles[0]).toMatchObject({ name: "Due", total: 1 });
    expect(preview.input).toMatchObject({ title: expect.stringMatching(/^Morning \d{4}-/) });

    const { runId } = await sendDigest(scope, digest.id, deps, {
      now: new Date("2026-03-10T07:05:00Z"),
    });
    const run = await getRun(scope, runId);
    expect(run).toMatchObject({
      status: "succeeded",
      trigger: { kind: "digest", via: { kind: "digest", id: digest.id, name: "Morning" } },
    });
    expect(deliveries).toEqual([
      {
        title: "Morning 2026-03-10",
        body: "# Morning — 2026-03-10\n\n## Due (1)\n- Renew — 2026-03-08\n",
      },
    ]);
    expect((await listDigests(scope))[0]).toMatchObject({ lastRunId: runId });

    // A weekly digest of every tile (empty tile list) includes the inbox line.
    await updateDigest(scope, digest.id, {
      name: "Weekly",
      destinationId,
      tileIds: [],
      schedule: "weekly",
      weekday: 1,
      hour: 9,
      timeZone: "UTC",
    });
    expect(await runDueDigests(db, deps, new Date("2026-03-16T09:01:00Z"))).toEqual({
      sent: 1,
      skipped: 0,
    });
    const last = deliveries.at(-1) as { body: string };
    expect(last.body).toContain("## Inbox\n0 to triage · 0 pending · 0 failed");
  });
});
