/**
 * Phase 7: agent tokens bound to a workspace, and proposals that wait in triage until a
 * person accepts them.
 */
import { createTestDb } from "@scrapbook/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import {
  agentProposals,
  agentTypes,
  createAgentToken,
  deleteAgentToken,
  listAgentTokens,
  proposeRecord,
  resolveAgentToken,
} from "./agents";
import { decideInboxItem, getInboxItem, reprocessInboxItem } from "./inbox";
import { getRecord } from "./records";
import { WorkspaceScope } from "./scope";
import { SecretBox } from "./secrets";
import { createTestUser } from "./test-helpers";
import { createType } from "./types";
import { createWorkspace, updateWorkspace } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

const deps = { box: new SecretBox(Buffer.alloc(32, 3).toString("base64")) };

describe("agents", () => {
  let scope: WorkspaceScope;
  let hidden: WorkspaceScope;
  let userId: string;

  beforeAll(async () => {
    const user = await createTestUser(db);
    userId = user.id;
    const ws = await createWorkspace(db, user.id, { key: "agents_main", name: "Agents" });
    scope = new WorkspaceScope(db, ws.id);
    const ws2 = await createWorkspace(db, user.id, { key: "agents_hidden", name: "Private" });
    await updateWorkspace(db, user.id, ws2.id, { settings: { hiddenFromSearch: true } });
    hidden = new WorkspaceScope(db, ws2.id);
    await createType(scope, ws, {
      name: "Notes",
      fields: [
        { key: "title", name: "Title", kind: "text", options: {}, required: true },
        { key: "link", name: "Link", kind: "url", options: {} },
        { key: "score", name: "Score", kind: "number", options: {} },
      ],
    });
  });

  it("binds tokens to one workspace and keeps hidden workspaces opt-in", async () => {
    const { token, item } = await createAgentToken(scope, userId, { name: "Assistant" });
    expect(token).toMatch(/^sbm_/);
    expect(item.prefix).toBe(token.slice(0, 10));
    const who = await resolveAgentToken(db, token);
    expect(who?.workspace.key).toBe("agents_main");
    expect(who?.canPropose).toBe(false);
    expect(await resolveAgentToken(db, "sbm_nope")).toBeNull();
    expect(await resolveAgentToken(db, null)).toBeNull();
    expect((await listAgentTokens(scope))[0]?.lastUsedAt).not.toBeNull();

    await expect(createAgentToken(hidden, userId, { name: "x" })).rejects.toThrow(/hidden/);
    const ok = await createAgentToken(hidden, userId, { name: "x", allowHidden: true });
    expect((await resolveAgentToken(db, ok.token))?.workspace.key).toBe("agents_hidden");

    // Tokens of one workspace can't be listed or revoked from another.
    expect(await listAgentTokens(hidden)).toHaveLength(1);
    await expect(deleteAgentToken(hidden, item.id)).rejects.toThrow(/not found/i);
    await deleteAgentToken(scope, item.id);
    expect(await resolveAgentToken(db, token)).toBeNull();
  });

  it("describes types for agents with a JSON Schema", async () => {
    const [notes] = await agentTypes(scope);
    expect(notes?.key).toBe("notes");
    expect(notes?.fields.map((f) => f.key)).toEqual(["title", "link", "score"]);
    expect(notes?.schema).toMatchObject({
      type: "object",
      properties: { score: { type: "number" } },
    });
    expect(await agentTypes(hidden)).toEqual([]);
  });

  it("turns proposals into triage items that only a person can apply", async () => {
    const agent = { tokenId: "00000000-0000-7000-8000-000000000001", name: "Assistant" };
    await expect(proposeRecord(scope, { type: "notes", data: { nope: 1 } }, agent)).rejects.toThrow(
      /Unknown fields/,
    );
    await expect(proposeRecord(hidden, { type: "notes", data: {} }, agent)).rejects.toThrow(
      /No type/,
    );

    const item = await proposeRecord(
      scope,
      {
        type: "notes",
        data: { title: " Read later ", link: "https://example.com/a", score: "4" },
        note: "Mentioned in chat",
      },
      agent,
    );
    expect(item.status).toBe("triage");
    expect(item.title).toBe("Read later");
    expect(item.text).toBe("Mentioned in chat");
    expect(item.proposal).toMatchObject({
      kind: "record",
      data: { title: "Read later", link: "https://example.com/a", score: 4 },
      issues: [],
    });
    expect(item.recordId).toBeNull();
    await expect(reprocessInboxItem(scope, item.id, deps)).rejects.toThrow(/aren't classified/);
    await expect(decideInboxItem(scope, item.id, { kind: "save" }, deps)).rejects.toThrow(
      /Accept or dismiss/,
    );

    const done = await decideInboxItem(
      scope,
      item.id,
      { kind: "accept", data: { title: "Edited", score: 5 } },
      deps,
    );
    expect(done.status).toBe("done");
    const record = await getRecord(scope, done.recordId!);
    expect(record.data).toEqual({ title: "Edited", score: 5 });

    const invalid = await proposeRecord(scope, { type: "notes", data: { score: 1 } }, agent);
    expect(invalid.proposal?.kind === "record" && invalid.proposal.issues.length).toBe(1);
    const dismissed = await decideInboxItem(scope, invalid.id, { kind: "dismiss" }, deps);
    expect(dismissed.status).toBe("dismissed");

    const mine = await agentProposals(scope, agent.tokenId);
    expect(mine.map((p) => p.status)).toEqual(["dismissed", "done"]);
    expect(await agentProposals(scope, "00000000-0000-7000-8000-000000000002")).toEqual([]);
    expect((await getInboxItem(scope, item.id)).proposal?.kind).toBe("record");
  });
});
