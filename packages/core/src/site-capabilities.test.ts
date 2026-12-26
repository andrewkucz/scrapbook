/**
 * Site capabilities (ADR 0035): versions and their tests, the site as an action provider
 * (destinations), site importers and enrichers, drift and recovery, expiry and rotated cookies,
 * the AI proposer's limits, workspace isolation and export. A fake site; no live calls, no bridge.
 */
import { createTestDb } from "@scrapbook/db/testing";
import type { CapabilityDefinition } from "@scrapbook/sites/capability";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { createAccount } from "./accounts";
import { proposeSiteCapability, proposedDefinition } from "./capability-proposer";
import { findAction, listConnectorActions } from "./connectors";
import { createDestination, sendToDestination } from "./destinations";
import { createEnricher, searchEnrichment } from "./enrichers";
import { NotFoundError, ValidationError } from "./errors";
import { createImporter, startImport } from "./importers";
import { createRecord, listRecords } from "./records";
import { WorkspaceScope } from "./scope";
import { SecretBox } from "./secrets";
import {
  activateCapabilityVersion,
  capabilityCurl,
  deleteCapabilityVersion,
  listSiteCapabilities,
  retireCapabilityVersion,
  runSiteCapability,
  saveCapabilityVersion,
  testCapabilityVersion,
} from "./site-capabilities";
import { sessionCredentialFor, sessionRowFor } from "./site-sessions";
import { createSite, getSite, saveSession } from "./sites";
import { createTestUser } from "./test-helpers";
import { createType } from "./types";
import { buildWorkspaceZip } from "./workspace-export";
import { restoreWorkspace } from "./workspace-restore";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

const box = new SecretBox(Buffer.alloc(32, 9).toString("base64"));
const HOST = "https://shop.example.com";

const state = (sid: string) => ({
  storageState: {
    cookies: [
      {
        name: "sid",
        value: sid,
        domain: "shop.example.com",
        path: "/",
        expires: -1,
        httpOnly: true,
        secure: true,
        sameSite: "Lax" as const,
      },
    ],
    origins: [],
  },
  userAgent: "Test/1.0",
});

const listItems: CapabilityDefinition = {
  version: 1,
  key: "items.list",
  name: "List items",
  effect: "read",
  input: {
    type: "object",
    properties: { q: { type: "string", default: "" } },
  },
  output: {
    type: "array",
    items: {
      type: "object",
      properties: { id: { type: "string" }, title: { type: "string" } },
      required: ["id", "title"],
    },
  },
  execution: {
    kind: "http",
    request: { method: "GET", url: `${HOST}/api/items`, query: { q: "{{input.q}}" } },
    response: { status: [200], output: "body.items" },
  },
};

const createItem: CapabilityDefinition = {
  version: 1,
  key: "items.create",
  name: "Create item",
  effect: "write",
  input: {
    type: "object",
    properties: { title: { type: "string" } },
    required: ["title"],
  },
  output: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  execution: {
    kind: "http",
    request: { method: "POST", url: `${HOST}/api/items`, body: "{'title': input.title}" },
    response: { status: [201], output: "body" },
  },
};

/** The fake site: answers with the session cookie, and can drift, sign out or rotate. */
function fakeSite() {
  const site = {
    mode: "ok" as "ok" | "drift" | "signedOut" | "rotate",
    seen: [] as { method: string; url: string; cookie: string | null; body: string | null }[],
    items: [
      { id: "a1", title: "Alpha", price: 3 },
      { id: "b2", title: "Beta", price: 5 },
    ],
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      const req = new Request(url, init);
      const cookie = req.headers.get("cookie");
      const body = req.method === "GET" ? null : await req.text();
      site.seen.push({ method: req.method, url: req.url, cookie, body });
      if (site.mode === "signedOut" || !cookie?.includes("sid=")) {
        return new Response("sign in", { status: 401 });
      }
      const u = new URL(req.url);
      if (u.pathname === "/api/items" && req.method === "GET") {
        const q = u.searchParams.get("q") ?? "";
        const items = site.items.filter((i) => i.title.toLowerCase().includes(q.toLowerCase()));
        if (site.mode === "drift") return Response.json({ results: items });
        return Response.json(
          { items },
          site.mode === "rotate"
            ? { headers: { "set-cookie": "sid=rotated; Path=/; Secure" } }
            : {},
        );
      }
      if (u.pathname === "/api/items" && req.method === "POST") {
        const { title } = JSON.parse(body ?? "{}") as { title: string };
        const item = { id: `n${site.items.length + 1}`, title, price: 0 };
        site.items.push(item);
        return Response.json(item, { status: 201 });
      }
      return new Response("not found", { status: 404 });
    },
  };
  return site;
}

describe("site capabilities", () => {
  let scope: WorkspaceScope;
  let other: WorkspaceScope;
  let siteId: string;
  let accountId: string;
  let typeId: string;
  let ws: Awaited<ReturnType<typeof createWorkspace>>;
  const site = fakeSite();
  const deps = () => ({ box, fetch: site.fetch, paceMs: 0 });

  beforeAll(async () => {
    const user = await createTestUser(db);
    ws = await createWorkspace(db, user.id, { key: "caps_a", name: "A" });
    scope = new WorkspaceScope(db, ws.id);
    other = new WorkspaceScope(
      db,
      (await createWorkspace(db, user.id, { key: "caps_b", name: "B" })).id,
    );
    siteId = (await createSite(scope, { name: "Shop", startUrl: `${HOST}/`, provider: "shop" })).id;
    accountId = (
      await createAccount(scope, box, {
        provider: "shop",
        label: "Me",
        credential: { type: "login", username: "me@example.com", password: "s3cret-pw" },
      })
    ).id;
    await saveSession(scope, box, {
      siteId,
      accountId,
      state: state("s1"),
      status: "authenticated",
      authVersionId: null,
      checkError: null,
      expiresAt: null,
    });
    typeId = (
      await createType(scope, ws, {
        name: "Items",
        fields: [
          { key: "title", name: "Title", kind: "text", options: {} },
          { key: "ref", name: "Ref", kind: "externalRef", options: { provider: "shop" } },
        ],
      })
    ).id;
  });

  it("versions definitions, refusing ones that leave the site", async () => {
    await expect(
      saveCapabilityVersion(scope, siteId, {
        definition: {
          ...listItems,
          execution: {
            ...listItems.execution,
            request: { method: "GET", url: "https://evil.test/x" },
          },
        },
      }),
    ).rejects.toThrow(ValidationError);
    await expect(
      saveCapabilityVersion(scope, siteId, {
        definition: {
          ...createItem,
          execution: {
            ...createItem.execution,
            request: { method: "DELETE", url: `${HOST}/api/items` },
          },
        },
      }),
    ).rejects.toThrow(ValidationError);
    const v1 = await saveCapabilityVersion(scope, siteId, { definition: listItems });
    const v2 = await saveCapabilityVersion(scope, siteId, {
      definition: { ...listItems, name: "List items v2" },
    });
    expect([v1.version, v2.version, v1.status]).toEqual([1, 2, "draft"]);
    await expect(activateCapabilityVersion(scope, siteId, v1.id)).rejects.toThrow(/Test/);
    await deleteCapabilityVersion(scope, siteId, v2.id);
    // Nothing is active yet: no action shows.
    expect(await listConnectorActions(scope, siteId)).toEqual([]);
    expect((await getSite(scope, siteId)).capabilities).toEqual({ active: 0, degraded: 0 });
    await expect(listSiteCapabilities(other, siteId)).rejects.toThrow(NotFoundError);
  });

  it("tests a version live, keeps a redacted fixture and activates it", async () => {
    const [cap] = await listSiteCapabilities(scope, siteId);
    const version = cap!.versions[0]!;
    const run = await testCapabilityVersion(
      scope,
      { siteId, versionId: version.id, accountId, input: { q: "" } },
      deps(),
    );
    expect(run.error).toBeNull();
    expect(run).toMatchObject({
      kind: "test",
      status: "succeeded",
      capabilityVersionId: version.id,
    });
    expect(site.seen.at(-1)).toMatchObject({ method: "GET", cookie: "sid=s1" });

    const [after] = await listSiteCapabilities(scope, siteId);
    expect(after!.active).toMatchObject({ id: version.id, status: "active", health: "ok" });
    expect(after!.actionId).toBe("site:shop:items.list");
    const fixture = (after!.active!.definition as CapabilityDefinition).fixtures?.[0];
    expect(fixture?.output).toEqual(site.items.slice(0, 2));
    // The session cookie never lands in the fixture.
    expect(JSON.stringify(after!.active!.definition)).not.toContain("s1");

    const curl = await capabilityCurl(scope, { siteId, versionId: version.id, input: { q: "al" } });
    expect(curl.curl).toContain("https://shop.example.com/api/items?q=al");
    expect(curl.curl).toContain("$SESSION_COOKIES");
    expect((await getSite(scope, siteId)).capabilities).toEqual({ active: 1, degraded: 0 });
  });

  it("runs writes only when confirmed, then as a destination", async () => {
    const v = await saveCapabilityVersion(scope, siteId, { definition: createItem });
    await expect(
      testCapabilityVersion(
        scope,
        { siteId, versionId: v.id, accountId, input: { title: "Test" } },
        deps(),
      ),
    ).rejects.toThrow(/Confirm/);
    const run = await testCapabilityVersion(
      scope,
      { siteId, versionId: v.id, accountId, input: { title: "Test" }, confirm: true },
      deps(),
    );
    expect(run.status).toBe("succeeded");
    expect(site.seen.at(-1)).toMatchObject({ method: "POST", body: '{"title":"Test"}' });

    const found = await findAction(scope, "site:shop:items.create", deps());
    expect(found?.action).toMatchObject({ effect: "write", provider: "shop" });

    const dest = await createDestination(scope, {
      name: "Add to shop",
      actionId: "site:shop:items.create",
      accountId,
      mapping: `{"title": record.data.title}`,
    });
    const record = await createRecord(scope, { typeId, data: { title: "Gamma" } });
    const sent = await sendToDestination(scope, { id: dest.id, recordId: record.id }, deps());
    expect(sent).toMatchObject({ status: "succeeded" });
    expect(site.items.at(-1)).toMatchObject({ title: "Gamma" });
  });

  it("imports records from a read capability, and refuses writes as a source", async () => {
    await expect(
      createImporter(scope, {
        name: "x",
        typeId,
        format: "site",
        source: { site: "shop", capability: "items.create" },
        accountId,
        mapping: "{}",
      }),
    ).rejects.toThrow(/importers only run read/);
    const importer = await createImporter(scope, {
      name: "Shop items",
      typeId,
      format: "site",
      source: { site: "shop", capability: "items.list", input: { q: "a" } },
      accountId,
      mapping: `{"title": row.title, "ref": {"provider": "shop", "id": row.id}}`,
      matchField: "ref",
    });
    const result = await startImport(scope, { id: importer.id }, deps());
    expect(result).toMatchObject({ status: "done" });
    const { items } = await listRecords(scope, { typeId });
    expect(items.map((r) => r.data.title)).toEqual(expect.arrayContaining(["Alpha", "Beta"]));
  });

  it("searches with a site enricher", async () => {
    const enricher = await createEnricher(scope, {
      name: "Shop lookup",
      provider: "shop",
      kind: "site",
      typeId,
      refField: "ref",
      accountId,
      config: {
        search: {
          capability: "items.list",
          input: `{"q": query}`,
          results: "$",
          candidate: `{"id": id, "title": title}`,
        },
      },
      query: "record.data.title",
      mapping: `{"title": result.title}`,
    });
    const record = await createRecord(scope, { typeId, data: { title: "Beta" } });
    const found = await searchEnrichment(scope, { id: enricher.id, recordId: record.id }, deps());
    expect(found.candidates).toEqual([expect.objectContaining({ id: "b2", title: "Beta" })]);
  });

  it("marks a capability degraded when the site changes, and recovers", async () => {
    site.mode = "drift";
    await expect(
      runSiteCapability(
        scope,
        { provider: "shop", key: "items.list", accountId, input: {} },
        deps(),
      ),
    ).rejects.toThrow(ValidationError);
    let [cap] = (await listSiteCapabilities(scope, siteId)).filter((c) => c.key === "items.list");
    expect(cap!.active).toMatchObject({ health: "degraded" });
    expect(cap!.active!.healthError).toBeTruthy();
    expect((await getSite(scope, siteId)).capabilities.degraded).toBe(1);

    site.mode = "ok";
    await runSiteCapability(
      scope,
      { provider: "shop", key: "items.list", accountId, input: {} },
      deps(),
    );
    [cap] = (await listSiteCapabilities(scope, siteId)).filter((c) => c.key === "items.list");
    expect(cap!.active).toMatchObject({ health: "ok", healthError: null });
  });

  it("keeps rotated cookies and marks the session expired on a sign-out", async () => {
    site.mode = "rotate";
    await runSiteCapability(
      scope,
      { provider: "shop", key: "items.list", accountId, input: {} },
      deps(),
    );
    const account = (await scope.findById(
      (await import("@scrapbook/db")).schema.accounts,
      accountId,
    ))!;
    const credential = await sessionCredentialFor(scope, box, account);
    expect(credential.cookies.find((c) => c.name === "sid")?.value).toBe("rotated");

    site.mode = "signedOut";
    await expect(
      runSiteCapability(
        scope,
        { provider: "shop", key: "items.list", accountId, input: {} },
        deps(),
      ),
    ).rejects.toThrow(ValidationError);
    expect((await sessionRowFor(scope, accountId))?.status).toBe("expired");
    // A sign-out isn't drift.
    const [cap] = (await listSiteCapabilities(scope, siteId)).filter((c) => c.key === "items.list");
    expect(cap!.active!.health).toBe("ok");
    site.mode = "ok";
    await saveSession(scope, box, {
      siteId,
      accountId,
      state: state("s1"),
      status: "authenticated",
      authVersionId: null,
      checkError: null,
      expiresAt: null,
    });
  });

  it("raises AI drafts to their effect and refuses ones that leave the site", async () => {
    const asRead = proposedDefinition(JSON.stringify({ ...createItem, effect: "read" }));
    expect(asRead.ok && asRead.definition.effect).toBe("write");

    const [cap] = (await listSiteCapabilities(scope, siteId)).filter((c) => c.key === "items.list");
    const llm = (definitions: unknown[]) => ({
      apiKey: "k",
      model: "m",
      fetch: async () =>
        Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  capabilities: definitions.map((d) => ({
                    definition_json: JSON.stringify(d),
                    why: "fixed",
                  })),
                  reason: "repair",
                }),
              },
            },
          ],
        }),
    });
    const offSite = {
      ...listItems,
      execution: {
        ...listItems.execution,
        request: { method: "GET", url: "https://evil.test/api" },
      },
    };
    await expect(
      proposeSiteCapability(scope, siteId, { versionId: cap!.active!.id }, { llm: llm([offSite]) }),
    ).rejects.toThrow(/refused/);
    const repaired = await proposeSiteCapability(
      scope,
      siteId,
      { versionId: cap!.active!.id },
      { llm: llm([{ ...listItems, key: "something.else", name: "Repaired" }]) },
    );
    // A repair keeps the key, and is only a draft.
    expect(repaired[0]).toMatchObject({ key: "items.list", status: "draft", source: "ai" });
    await expect(
      proposeSiteCapability(scope, siteId, { versionId: cap!.active!.id }, { llm: null }),
    ).rejects.toThrow(/AI/);
  });

  it("retires an active version, taking its action away", async () => {
    const [cap] = (await listSiteCapabilities(scope, siteId)).filter(
      (c) => c.key === "items.create",
    );
    await retireCapabilityVersion(scope, siteId, cap!.active!.id);
    expect(await findAction(scope, "site:shop:items.create", deps())).toBeNull();
    await expect(
      runSiteCapability(
        scope,
        { provider: "shop", key: "items.create", accountId, input: { title: "x" } },
        deps(),
      ),
    ).rejects.toThrow(/no active capability/);
  });

  it("exports capabilities with the site", async () => {
    const { zip } = await buildWorkspaceZip(scope);
    const owner = await createTestUser(db);
    const { workspace } = await restoreWorkspace(db, owner.id, zip);
    const restored = new WorkspaceScope(db, workspace.id);
    const [restoredSite] = await (await import("./sites")).listSites(restored);
    const caps = await listSiteCapabilities(restored, restoredSite!.id);
    expect(caps.map((c) => [c.key, c.active?.status ?? null])).toEqual([
      ["items.create", null],
      ["items.list", "active"],
    ]);
    expect(new TextDecoder().decode(zip)).not.toContain("s3cret-pw");
  });
});
