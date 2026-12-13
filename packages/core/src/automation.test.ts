/**
 * Phase 5: outbound automation. A webhook connector signed with an HMAC account, a trigger
 * that fires when a record reaches a state, and "copy as curl". The receiver is a fake.
 */
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, signBody, toCurl } from "@scrapbook/connectors";
import { schema } from "@scrapbook/db";
import { createTestDb } from "@scrapbook/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { createAccount } from "./accounts";
import { createConnector, getConnector, listConnectorActions } from "./connectors";
import { type DestinationDeps, createDestination, listRuns, renderCurl } from "./destinations";
import { createRecord, getRecord, updateRecord } from "./records";
import { WorkspaceScope } from "./scope";
import { SecretBox } from "./secrets";
import { createTestUser } from "./test-helpers";
import { createTrigger, fireTriggers, listTriggers, testTrigger } from "./triggers";
import { createType } from "./types";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

const SECRET = "a-long-shared-signing-secret";
const HOOK = "https://automation.example/webhook/abc";

/** The receiving end: checks the signature like a real receiver would. */
function fakeReceiver() {
  const deliveries: { body: unknown; signatureOk: boolean; headers: Headers }[] = [];
  const fetch = (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input as string | URL);
    expect(url).toBe(HOOK);
    const headers = new Headers(init?.headers);
    const body = init?.body as string;
    const ts = headers.get(TIMESTAMP_HEADER) ?? "";
    deliveries.push({
      body: JSON.parse(body),
      headers,
      signatureOk: headers.get(SIGNATURE_HEADER) === `sha256=${signBody(SECRET, ts, body)}`,
    });
    return new Response(JSON.stringify({ received: true }), { status: 200 });
  }) as typeof globalThis.fetch;
  return { fetch, deliveries };
}

describe("automation", () => {
  let scope: WorkspaceScope;
  let typeId: string;
  let destinationId: string;
  const receiver = fakeReceiver();
  let deps: DestinationDeps;

  beforeAll(async () => {
    const user = await createTestUser(db);
    const ws = await createWorkspace(db, user.id, { key: "auto_main", name: "Auto" });
    scope = new WorkspaceScope(db, ws.id);
    const box = new SecretBox(Buffer.alloc(32, 9).toString("base64"));
    deps = { box, fetch: receiver.fetch };

    const connector = await createConnector(scope, {
      name: "Automations",
      kind: "webhook",
      webhookUrl: HOOK,
    });
    expect(connector).toMatchObject({
      kind: "webhook",
      provider: "automations",
      webhookUrl: HOOK,
      effectiveBaseUrl: HOOK,
      actionCount: 1,
    });
    const [action] = await listConnectorActions(scope, connector.id);
    expect(action!.id).toBe("webhook:automations:send");

    const account = await createAccount(scope, box, {
      provider: "automations",
      label: "Signing key",
      credential: { type: "hmac", secret: SECRET },
    });
    expect(account.hint).toBe("Signing secret ••••cret");

    typeId = (
      await createType(scope, ws, {
        name: "Tasks",
        fields: [
          { key: "title", name: "Title", kind: "text", options: {} },
          {
            key: "status",
            name: "Status",
            kind: "select",
            options: {
              choices: [
                { key: "todo", label: "To do" },
                { key: "done", label: "Done" },
              ],
            },
          },
        ],
      })
    ).id;
    destinationId = (
      await createDestination(scope, {
        name: "Tell the automation",
        actionId: action!.id,
        accountId: account.id,
        mapping: `{"title": record.title, "status": record.data.status, "id": record.id}`,
        requireApproval: false,
      })
    ).id;
    expect((await getConnector(scope, connector.id)).destinationCount).toBe(1);
  });

  it("fires when a record reaches the state, once per transition", async () => {
    const trigger = await createTrigger(scope, {
      name: "Done tasks",
      typeId,
      condition: `record.data.status = "done"`,
      destinationId,
    });

    const write = async (id: string | null, data: Record<string, unknown>) => {
      if (!id) {
        const created = await createRecord(scope, { typeId, data });
        await fireTriggers(scope, null, created, deps);
        return created.id;
      }
      const before = await getRecord(scope, id);
      const after = await updateRecord(scope, id, data);
      await fireTriggers(scope, before, after, deps);
      return id;
    };

    const id = await write(null, { title: "Write report", status: "todo" });
    expect(receiver.deliveries).toHaveLength(0);
    await write(id, { status: "done" });
    expect(receiver.deliveries).toHaveLength(1);
    // Still done: an unrelated edit doesn't send again.
    await write(id, { title: "Write the report" });
    expect(receiver.deliveries).toHaveLength(1);
    // Reopened and finished again: a new transition.
    await write(id, { status: "todo" });
    await write(id, { status: "done" });
    expect(receiver.deliveries).toHaveLength(2);
    // Created already done: fires on create.
    await write(null, { title: "Already finished", status: "done" });
    expect(receiver.deliveries).toHaveLength(3);

    const d = receiver.deliveries[1]!;
    expect(d.body).toEqual({ title: "Write the report", status: "done", id });
    expect(d.signatureOk).toBe(true);
    expect(d.headers.get("x-scrapbook-delivery")).toBeTruthy();

    const { items } = await listRuns(scope, { recordId: id });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      status: "succeeded",
      trigger: { kind: "record", via: { kind: "trigger", id: trigger.id, name: "Done tasks" } },
    });
    const [listed] = await listTriggers(scope, { typeId });
    expect(listed).toMatchObject({ fires: 3, destinationName: "Tell the automation" });
    expect(listed!.lastFiredAt).not.toBeNull();
  });

  it("never lets a broken trigger fail the write", async () => {
    await scope.insert(schema.triggers, {
      name: "Broken",
      typeId,
      condition: `$number("not a number")`,
      destinationId,
    });
    const created = await createRecord(scope, { typeId, data: { title: "x", status: "done" } });
    const fired = await fireTriggers(scope, null, created, deps);
    // The working trigger still fired; the broken one was skipped.
    expect(fired).toHaveLength(1);
  });

  it("tests a condition against a record", async () => {
    const r = await createRecord(scope, { typeId, data: { title: "t", status: "todo" } });
    expect(
      await testTrigger(scope, { condition: `record.data.status = "todo"`, recordId: r.id }),
    ).toMatchObject({ matched: true, error: null, context: { previous: null } });
    expect(
      (await testTrigger(scope, { condition: `record.(`, recordId: r.id })).error,
    ).toBeTruthy();
  });

  it("renders a send as curl without the secret", async () => {
    const r = await createRecord(scope, { typeId, data: { title: "It's done", status: "done" } });
    const out = await renderCurl(scope, { id: destinationId, recordId: r.id }, deps);
    expect(out.issues).toEqual([]);
    expect(out.request).toMatchObject({
      method: "POST",
      url: HOOK,
      headers: { "x-scrapbook-signature": "sha256=$SIGNATURE" },
    });
    expect(out.curl).toContain(`curl -X POST '${HOOK}'`);
    expect(out.curl).toContain('-H "x-scrapbook-signature: sha256=$SIGNATURE"');
    // Single quotes in the body are escaped for the shell.
    expect(out.curl).toContain(`It'\\''s done`);
    expect(out.curl).not.toContain(SECRET);
  });
});

describe("toCurl", () => {
  it("quotes values and keeps placeholders expandable", () => {
    const curl = toCurl({
      method: "GET",
      url: "https://api.example/items?q=a b",
      headers: new Headers({ "x-api-key": "$API_KEY", accept: "application/json" }),
      body: null,
    });
    expect(curl).toBe(
      [
        `curl -X GET 'https://api.example/items?q=a b'`,
        `  -H 'accept: application/json'`,
        `  -H "x-api-key: $API_KEY"`,
      ].join(" \\\n"),
    );
  });
});
