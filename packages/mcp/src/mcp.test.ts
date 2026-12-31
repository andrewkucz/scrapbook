/**
 * The MCP server through the real SDK client: tokens scope it to one workspace, read tools
 * work, and propose tools exist only for tokens that may propose.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  WorkspaceScope,
  createAgentToken,
  createRecord,
  createType,
  createWorkspace,
  listInbox,
} from "@scrapbook/core";
import { createTestUser } from "@scrapbook/core/test-helpers";
import { createTestDb } from "@scrapbook/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { handleMcpRequest } from "./index";

const db = createTestDb();
afterAll(() => db.$client.end());

const APP = "https://scrapbook.test";

async function connect(token: string) {
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${APP}/api/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: (input, init) =>
      handleMcpRequest(new Request(input as string | URL, init), { db, appUrl: APP }),
  });
  await client.connect(transport);
  return client;
}

function json(result: unknown) {
  const r = result as { content: { type: string; text: string }[]; isError?: boolean };
  const text = r.content[0]!.text;
  return r.isError
    ? { error: true, value: text }
    : { error: false, value: JSON.parse(text) as unknown };
}

describe("mcp", () => {
  let readToken: string;
  let proposeToken: string;
  let otherToken: string;
  let scope: WorkspaceScope;
  let recordId: string;

  beforeAll(async () => {
    const user = await createTestUser(db);
    const ws = await createWorkspace(db, user.id, { key: "mcp_main", name: "Main" });
    scope = new WorkspaceScope(db, ws.id);
    await createType(scope, ws, {
      name: "Clips",
      fields: [
        { key: "title", name: "Title", kind: "text", options: {} },
        { key: "link", name: "Link", kind: "url", options: {} },
        { key: "secret", name: "Secret", kind: "text", options: {}, hidden: true },
      ],
    });
    const types = await scope.db.query.typeDefs.findMany();
    const clips = types.find((t) => t.workspaceId === ws.id)!;
    recordId = (await createRecord(scope, { typeId: clips.id, data: { title: "First clip" } })).id;
    readToken = (await createAgentToken(scope, user.id, { name: "Reader" })).token;
    proposeToken = (await createAgentToken(scope, user.id, { name: "Helper", canPropose: true }))
      .token;
    const other = await createWorkspace(db, user.id, { key: "mcp_other", name: "Other" });
    otherToken = (
      await createAgentToken(new WorkspaceScope(db, other.id), user.id, { name: "Elsewhere" })
    ).token;
  });

  it("rejects requests without a valid token", async () => {
    const res = await handleMcpRequest(
      new Request(`${APP}/api/mcp`, { method: "POST", body: "{}" }),
      { db, appUrl: APP },
    );
    expect(res.status).toBe(401);
    await expect(connect("sbm_wrong")).rejects.toThrow();
  });

  it("serves read tools scoped to the token's workspace", async () => {
    const client = await connect(readToken);
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toEqual(["list_types", "search_records", "get_record"]);

    const types = json(await client.callTool({ name: "list_types", arguments: {} }));
    expect(types.value).toMatchObject({ types: [{ key: "clips", records: 1 }] });

    const found = json(
      await client.callTool({
        name: "search_records",
        arguments: { type: "clips", query: "first" },
      }),
    );
    expect(found.value).toMatchObject({
      total: 1,
      records: [
        { id: recordId, type: "clips", title: "First clip", url: `${APP}/records/${recordId}` },
      ],
    });

    const filtered = async (field: string, value: string) =>
      json(
        await client.callTool({
          name: "search_records",
          arguments: { type: "clips", filters: [{ field, op: "contains", value }] },
        }),
      );
    expect((await filtered("title", "FIRST")).value).toMatchObject({ total: 1 });
    expect((await filtered("title", "second")).value).toMatchObject({ total: 0 });
    expect(await filtered("secret", "x")).toEqual({
      error: true,
      value: 'This type has no field "secret"',
    });

    const missing = json(
      await client.callTool({ name: "search_records", arguments: { type: "nope" } }),
    );
    expect(missing.error).toBe(true);

    const got = json(await client.callTool({ name: "get_record", arguments: { id: recordId } }));
    expect(got.value).toMatchObject({ data: { title: "First clip" } });
    await client.close();

    // Another workspace's token can't see this record.
    const outsider = await connect(otherToken);
    const hidden = json(
      await outsider.callTool({ name: "get_record", arguments: { id: recordId } }),
    );
    expect(hidden.error).toBe(true);
    await outsider.close();
  });

  it("lets proposing tokens add proposals to triage, and nothing more", async () => {
    const client = await connect(proposeToken);
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toContain("propose_record");
    expect(tools).toContain("propose_action");

    const res = json(
      await client.callTool({
        name: "propose_record",
        arguments: { type: "clips", data: { title: "Suggested", link: "https://example.com/x" } },
      }),
    );
    expect(res.value).toMatchObject({ status: "triage", issues: [] });

    const records = json(await client.callTool({ name: "search_records", arguments: {} }));
    expect((records.value as { total: number }).total).toBe(1);

    const inbox = await listInbox(scope, { status: "triage" });
    expect(inbox.items[0]?.proposal).toMatchObject({ kind: "record", typeName: "Clips" });
    expect(inbox.items[0]?.source).toMatchObject({ kind: "agent", agent: "Helper" });

    const mine = json(await client.callTool({ name: "list_my_proposals", arguments: {} }));
    expect(mine.value).toMatchObject({ proposals: [{ status: "triage", title: "Suggested" }] });
    await client.close();
  });
});
