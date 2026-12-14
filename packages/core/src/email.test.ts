/**
 * Email intake: raw MIME fixtures → inbox items, purposes as routing hints, `+key`
 * workspace selection, sender allow-lists and idempotent re-delivery. No network.
 */
import { readFileSync } from "node:fs";

import { createTestDb } from "@scrapbook/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { extractLinks, parseEmail, parseRecipient, receiveEmail, senderAllowed } from "./email";
import { type InboxDeps, listInbox } from "./inbox";
import { createRoute } from "./routes";
import { createRule } from "./rules";
import { WorkspaceScope } from "./scope";
import { SecretBox } from "./secrets";
import { createTestUser } from "./test-helpers";
import { createWorkspace, ensureDefaultWorkspace, updateWorkspace } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/email/${name}`, import.meta.url), "utf8");

const deps: InboxDeps = {
  box: new SecretBox(Buffer.alloc(32, 9).toString("base64")),
  // Signals fetch pages; every page is a plain title here.
  webFetch: async (input: string) =>
    new Response(`<title>Page at ${input}</title>`, { headers: { "content-type": "text/html" } }),
};

describe("email parsing", () => {
  it("reads purposes and workspace keys from the address", () => {
    expect(parseRecipient("save@in.example")).toEqual({
      address: "save@in.example",
      purpose: "save",
      workspaceKey: null,
    });
    expect(parseRecipient('"Bills" <Bills+Home_WS@in.example>')).toMatchObject({
      purpose: "bills",
      workspaceKey: "home_ws",
    });
  });

  it("extracts the links worth keeping", async () => {
    const email = await parseEmail(fixture("forward-links.eml"));
    expect(email).toMatchObject({
      messageId: "<fwd-1@example.test>",
      from: "pat@example.test",
      fromName: "Pat Example",
      subject: "Fwd: things to look at",
      to: ["save@inbox.example.test"],
    });
    expect(email.links).toEqual([
      "https://example.com/one",
      "https://example.org/two?utm_source=newsletter",
    ]);
    // HTML-only mail gets its text from the markup.
    const notice = await parseEmail(fixture("notice.eml"));
    expect(notice.text).toContain("Amount due: 42.00");
    expect(notice.links).toEqual(["https://service.example.test/statements/7"]);
    expect(extractLinks("see https://a.example/x.png and https://a.example/x).", null)).toEqual([
      "https://a.example/x",
    ]);
  });

  it("matches senders exactly or by domain", () => {
    expect(senderAllowed("a@b.example", [])).toBe(true);
    expect(senderAllowed("a@b.example", ["*@b.example"])).toBe(true);
    expect(senderAllowed("a@c.example", ["*@b.example", "x@c.example"])).toBe(false);
    expect(senderAllowed(null, ["*@b.example"])).toBe(false);
  });
});

describe("receiving email", () => {
  let ownerId: string;
  let defaultScope: WorkspaceScope;
  let home: WorkspaceScope;
  let homeId: string;

  beforeAll(async () => {
    ownerId = (await createTestUser(db)).id;
    const [first] = await ensureDefaultWorkspace(db, ownerId);
    defaultScope = new WorkspaceScope(db, first!.id);
    const ws = await createWorkspace(db, ownerId, { key: "home_ws", name: "Home" });
    homeId = ws.id;
    home = new WorkspaceScope(db, ws.id);
  });

  it("splits a save@ forward into one item per link, once", async () => {
    const raw = fixture("forward-links.eml");
    const result = await receiveEmail(db, ownerId, { raw }, deps);
    expect(result).toMatchObject({ accepted: true, reason: null, purpose: "save" });
    expect(result.items.map((i) => i.url)).toEqual([
      "https://example.com/one",
      "https://example.org/two?utm_source=newsletter",
    ]);
    expect(result.items[0]!.source).toMatchObject({
      kind: "email",
      purpose: "save",
      from: "pat@example.test",
      subject: "Fwd: things to look at",
    });

    // The relay retries: nothing new.
    const again = await receiveEmail(db, ownerId, { raw }, deps);
    expect(again.reason).toBe("Already received");
    expect(again.items.map((i) => i.id).sort()).toEqual(result.items.map((i) => i.id).sort());
    expect((await listInbox(defaultScope, {})).items).toHaveLength(2);
  });

  it("routes by purpose into the +key workspace, keeping the body as text", async () => {
    const route = await createRoute(home, { key: "statements", label: "Statements" });
    await createRule(home, {
      name: "Bills address",
      condition: `source.purpose = "bills"`,
      outcome: { kind: "route", routeId: route.id },
    });
    const result = await receiveEmail(db, ownerId, { raw: fixture("notice.eml") }, deps);
    expect(result.workspaceId).toBe(homeId);
    expect(result.items).toHaveLength(1);
    const [item] = result.items;
    expect(item!.url).toBe("https://service.example.test/statements/7");
    expect(item!.text).toContain("Your statement is ready");
    expect(item!.text).toContain("Due date: 2026-12-20");
    expect(item).toMatchObject({ status: "done", routeId: route.id });
  });

  it("refuses senders outside the allow-list and unknown workspaces", async () => {
    await updateWorkspace(db, ownerId, homeId, {
      settings: { emailAllowedSenders: ["*@trusted.example"] },
    });
    const raw = fixture("notice.eml").replace("notice-7", "notice-8");
    const refused = await receiveEmail(db, ownerId, { raw }, deps);
    expect(refused).toMatchObject({ accepted: false, items: [] });
    expect(refused.reason).toContain("billing@service.example.test");

    const unknown = await receiveEmail(
      db,
      ownerId,
      { raw, to: "bills+nope@inbox.example.test" },
      deps,
    );
    expect(unknown).toMatchObject({ accepted: false, workspaceId: null });
  });
});
