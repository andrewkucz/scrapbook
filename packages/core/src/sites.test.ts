/**
 * Websites through Scrape Weaver (ADRs 0038, 0039): adding a site and its logins with connect
 * sessions, its capabilities as actions, importers and enrichers, API requests through the
 * proxy, and giving the logins back on unlink. Weaver is faked behind `fetch`; no live calls.
 */
import { createTestDb } from "@scrapbook/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { AccountCredentialResolver, getAccount, listAccounts } from "./accounts";
import { listConnectorActions } from "./connectors";
import { createDestination, deleteDestination, sendToDestination } from "./destinations";
import { createEnricher, searchEnrichment } from "./enrichers";
import { NotFoundError, ValidationError } from "./errors";
import { createImporter, startImport } from "./importers";
import { createRecord, listRecords } from "./records";
import { WorkspaceScope } from "./scope";
import { SecretBox } from "./secrets";
import {
  checkSiteConnection,
  getSite,
  listLinkedSites,
  listSites,
  siteCapabilities,
  siteConnections,
  unlinkSite,
} from "./sites";
import { createTestUser } from "./test-helpers";
import { createType } from "./types";
import { FakeWeaver, fakeCapability, fakeConnection, fakeSite } from "./weaver-fake";
import { connectAccounts, connectStatus } from "./weaver-sessions";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
const box = new SecretBox(Buffer.alloc(32, 3).toString("base64"));
afterAll(() => db.$client.end());

describe("websites through Scrape Weaver", () => {
  const fake = new FakeWeaver(box);
  const deps = { box, weaver: fake.server };
  let scope: WorkspaceScope;
  let userId: string;
  let siteId: string;
  let accountId: string;
  let typeId: string;

  const connect = (input: Parameters<typeof connectAccounts>[3]) =>
    connectAccounts(scope, deps, userId, input);
  const poll = (sessionId: string) => connectStatus(scope, deps, sessionId, { wait: 0 });

  beforeAll(async () => {
    const user = await createTestUser(db);
    userId = user.id;
    const ws = await createWorkspace(db, user.id, { key: "weaver_sites", name: "Sites" });
    scope = new WorkspaceScope(db, ws.id);
    fake.addSite(
      fakeSite({
        id: "site_1",
        slug: "shelf",
        name: "Shelf",
        capabilities: [
          fakeCapability({ key: "books", name: "List books" }),
          fakeCapability({ key: "find", name: "Find a book" }),
          fakeCapability({ key: "add", name: "Add a book", effect: "write" }),
        ],
        connections: { total: 1, ready: 1, expired: 0 },
      }),
    );
    fake.addSite(fakeSite({ id: "site_2", slug: "other" }));
    const shelf = { id: "site_1", slug: "shelf", name: "Shelf" };
    fake.addConnection(
      fakeConnection({ id: "conn_1", label: "Ann", site: shelf, domains: ["shelf.example.com"] }),
    );
    fake.addConnection(fakeConnection({ id: "conn_3", label: "Bob", site: shelf }));
    fake.addConnection(
      fakeConnection({ id: "conn_2", site: { id: "site_2", slug: "other", name: "other" } }),
    );
    // Paired with nothing shared yet: websites come with their logins.
    await fake.pair(scope, user.id);
    typeId = (
      await createType(scope, ws, {
        name: "Books",
        fields: [
          { key: "title", name: "Title", kind: "text", options: {} },
          { key: "pages", name: "Pages", kind: "number", options: {} },
          { key: "ref", name: "Ref", kind: "externalRef", options: { provider: "shelf" } },
        ],
      })
    ).id;
  });

  it("adds a website from the login the person shared, and shows what Weaver says about it", async () => {
    expect(await listSites(scope, fake.server)).toEqual([]);
    const started = await connect({ kind: "newSite", startUrl: "https://shelf.example.com/in" });
    expect(started).toMatchObject({ url: expect.stringContaining("https://weaver.test/connect/") });
    // Weaver prefills a new site with what was typed here.
    expect(fake.latestSession()!.want).toEqual({
      kind: "site",
      suggest: { name: "shelf.example.com", startUrl: "https://shelf.example.com/in" },
    });
    expect(await poll(started.sessionId)).toMatchObject({ status: "pending", accounts: [] });

    fake.approve(fake.latestSession()!.id, ["conn_1"]);
    const done = await poll(started.sessionId);
    expect(done).toMatchObject({
      status: "completed",
      accounts: [{ provider: "shelf", label: "Ann" }],
      siteId: expect.any(String),
    });
    siteId = done.siteId!;
    accountId = done.accounts[0]!.id;
    // Polling again links nothing more.
    expect(await poll(started.sessionId)).toEqual(done);
    expect(await listAccounts(scope, box)).toHaveLength(1);

    const site = await getSite(scope, fake.server, siteId);
    expect(site).toMatchObject({
      provider: "shelf",
      name: "Shelf",
      weaverSiteId: "site_1",
      domains: ["shelf.example.com"],
      weaverUrl: "https://weaver.test/sites/site_1",
      live: { capabilities: 3, connections: { total: 1, ready: 1 } },
    });

    // The map's list doesn't ask Weaver; the Websites page does, once.
    const before = fake.calls.length;
    expect(await listLinkedSites(scope)).toMatchObject([{ id: siteId, live: null }]);
    expect(fake.calls.length).toBe(before);
    expect(await listSites(scope, fake.server)).toMatchObject([
      { id: siteId, live: { capabilities: 3 } },
    ]);
    expect(fake.calls.length).toBe(before + 1);
    expect(await listSites(scope, null)).toMatchObject([
      { id: siteId, live: null, weaverError: expect.stringContaining("SCRAPE_WEAVER_URL") },
    ]);

    // A change in Weaver is copied here when the site is opened.
    fake.sites.get("site_1")!.domains = ["shelf.example.com", "api.shelf.example.com"];
    expect((await getSite(scope, fake.server, siteId)).domains).toContain("api.shelf.example.com");
    expect((await listLinkedSites(scope))[0]!.domains).toContain("api.shelf.example.com");

    const capabilities = await siteCapabilities(scope, fake.server, siteId);
    expect(capabilities.map((c) => c.actionId)).toEqual([
      "site:shelf:books",
      "site:shelf:find",
      "site:shelf:add",
    ]);
  });

  it("adds logins to the site; a login that wasn't shared can't be used", async () => {
    const started = await connect({ kind: "site", siteId });
    expect(fake.latestSession()!.want).toEqual({ kind: "site", site: "site_1" });
    // The person shares the login already linked again, and a new one.
    fake.approve(fake.latestSession()!.id, ["conn_1", "conn_3"]);
    const done = await poll(started.sessionId);
    expect(done.siteId).toBe(siteId);
    expect(done.accounts.map((a) => a.label).sort()).toEqual(["Ann", "Bob"]);
    expect(done.accounts.find((a) => a.label === "Ann")!.id).toBe(accountId);
    expect(await listLinkedSites(scope)).toHaveLength(1);

    expect(await siteConnections(scope, box, fake.server, siteId)).toMatchObject([
      { id: "conn_1", label: "Ann", status: "ready", accountId, accountLabel: "Ann" },
      { id: "conn_3", label: "Bob", accountLabel: "Bob" },
    ]);
    // Weaver answers 404 for a connection outside the grant.
    await expect(
      checkSiteConnection(scope, box, fake.server, { id: siteId, connectionId: "conn_2" }),
    ).rejects.toThrow(NotFoundError);
  });

  it("signs a login in again with a repair session", async () => {
    const started = await connect({ kind: "repair", accountId });
    expect(fake.latestSession()!.want).toEqual({ kind: "repair", connection: "conn_1" });
    expect(await poll(started.sessionId)).toMatchObject({ status: "working" });
    fake.approve(fake.latestSession()!.id, ["conn_1"]);
    expect(await poll(started.sessionId)).toMatchObject({
      status: "completed",
      accounts: [{ id: accountId }],
      siteId,
    });

    // Without the owner's bridge, Weaver waits for it.
    fake.bridge = false;
    const waiting = await connect({ kind: "repair", accountId });
    expect(await poll(waiting.sessionId)).toMatchObject({
      status: "waiting",
      waitingFor: "bridge",
    });
    fake.bridge = true;
    fake.setStatus(fake.latestSession()!.id, "failed", { error: "Wrong password" });
    expect(await poll(waiting.sessionId)).toMatchObject({
      status: "failed",
      error: "Wrong password",
    });
  });

  it("runs capabilities as destination actions, as the account's login", async () => {
    const site = (await listLinkedSites(scope))[0]!;
    const actions = await listConnectorActions(scope, site.id, { weaver: fake.server });
    expect(actions.map((a) => [a.id, a.effect])).toEqual([
      ["site:shelf:books", "read"],
      ["site:shelf:find", "read"],
      ["site:shelf:add", "write"],
    ]);
    const runs: { key: string; body: unknown }[] = [];
    fake.run = (_site, key, body) => {
      runs.push({ key, body });
      if ((body.input as { title?: string }).title === "fail") {
        throw { code: "SIGN_IN_REQUIRED", message: "Sign in again" };
      }
      return { id: "b1", url: "https://shelf.example.com/b/b1" };
    };
    const record = await createRecord(scope, { typeId, data: { title: "Dune" } });
    const destination = await createDestination(
      scope,
      {
        name: "Add to Shelf",
        actionId: "site:shelf:add",
        accountId,
        mapping: `{"title": record.title}`,
      },
      { weaver: fake.server },
    );
    const run = await sendToDestination(scope, { id: destination.id, recordId: record.id }, deps);
    expect(run).toMatchObject({ status: "succeeded", ref: { id: "b1" } });
    expect(runs.at(-1)).toEqual({
      key: "add",
      body: { connection: "conn_1", input: { title: "Dune" } },
    });

    const failing = await createRecord(scope, { typeId, data: { title: "fail" } });
    const failed = await sendToDestination(
      scope,
      { id: destination.id, recordId: failing.id },
      deps,
    );
    expect(failed).toMatchObject({ status: "failed", error: expect.stringContaining("Sign in") });

    // Without Weaver, the action can't be found.
    await expect(
      createDestination(scope, { name: "x", actionId: "site:shelf:add", accountId, mapping: "{}" }),
    ).rejects.toThrow();

    // Unlinking waits for the destination to go.
    await expect(unlinkSite(scope, deps, site.id)).rejects.toThrow(/destination/);
    await deleteDestination(scope, destination.id);
  });

  it("imports from a read capability and refuses write ones", async () => {
    fake.run = (_site, key) =>
      key === "books" ? { items: [{ id: "b1", title: "Dune", pages: 412 }] } : null;
    await expect(
      createImporter(
        scope,
        {
          name: "x",
          typeId,
          format: "site",
          source: { site: "shelf", capability: "add" },
          accountId,
          mapping: "{}",
        },
        { weaver: fake.server },
      ),
    ).rejects.toThrow(/changes data/);
    const importer = await createImporter(
      scope,
      {
        name: "Shelf books",
        typeId,
        format: "site",
        source: { site: "shelf", capability: "books" },
        accountId,
        rows: "items",
        mapping: `{"title": row.title, "pages": row.pages, "ref": {"provider": "shelf", "id": row.id}}`,
        matchField: "ref",
      },
      { weaver: fake.server },
    );
    const run = await startImport(scope, { id: importer.id }, { box, weaver: fake.server });
    expect(run).toMatchObject({ status: "done", updated: 0, filename: "shelf · books" });
    const { items } = await listRecords(scope, { typeId, sort: "_title", dir: "asc" });
    expect(items.find((r) => r.data.pages === 412)).toBeTruthy();
  });

  it("enriches with a read capability", async () => {
    fake.run = (_site, key, body) =>
      key === "find"
        ? { results: [{ id: "b9", title: `Found ${(body.input as { q: string }).q}` }] }
        : null;
    const enricher = await createEnricher(
      scope,
      {
        name: "Shelf lookup",
        provider: "shelf",
        kind: "site",
        config: {
          search: {
            capability: "find",
            input: `{"q": query}`,
            results: "results",
            candidate: `{"id": id, "title": title}`,
          },
        },
        typeId,
        refField: "ref",
        mapping: `{"title": candidate.title}`,
        accountId,
      },
      { weaver: fake.server },
    );
    const record = await createRecord(scope, { typeId, data: { title: "Emma" } });
    const found = await searchEnrichment(
      scope,
      { id: enricher.id, recordId: record.id },
      { box, weaver: fake.server },
    );
    expect(found.candidates.map((c) => [c.id, c.title])).toEqual([["b9", "Found Emma"]]);
  });

  it("sends an API request with a website login through Weaver's proxy, on its domains only", async () => {
    const proxied: { connection: string; url: string; headers: Record<string, string> }[] = [];
    fake.proxy = (connection, request) => {
      proxied.push({ connection: connection.id, url: request.url, headers: request.headers ?? {} });
      return { status: 200, body: JSON.stringify([{ title: "Proxied", pages: 1 }]) };
    };
    const resolver = new AccountCredentialResolver(scope, box, fake.server);
    const credential = await resolver.resolve({
      workspaceId: scope.workspaceId,
      provider: "shelf",
      accountId,
    });
    expect(credential).toMatchObject({
      type: "session",
      connectionId: "conn_1",
      domains: ["shelf.example.com", "api.shelf.example.com"],
    });
    // No cookies or session state ever reach the hub.
    expect(JSON.stringify(credential)).not.toMatch(/cookie/i);

    const importer = await createImporter(
      scope,
      {
        name: "Shelf API",
        typeId,
        format: "api",
        source: { url: "https://api.shelf.example.com/books" },
        accountId,
        mapping: `{"title": row.title, "pages": row.pages}`,
      },
      { weaver: fake.server },
    );
    const run = await startImport(scope, { id: importer.id }, { box, weaver: fake.server });
    expect(run).toMatchObject({ status: "done", created: 1 });
    expect(proxied).toEqual([
      {
        connection: "conn_1",
        url: "https://api.shelf.example.com/books",
        headers: expect.objectContaining({ accept: "application/json" }),
      },
    ]);

    const elsewhere = await createImporter(
      scope,
      {
        name: "Elsewhere",
        typeId,
        format: "api",
        source: { url: "https://evil.example.net/steal" },
        accountId,
        mapping: "{}",
      },
      { weaver: fake.server },
    );
    await expect(
      startImport(scope, { id: elsewhere.id }, { box, weaver: fake.server }),
    ).rejects.toThrow(ValidationError);
    expect(proxied).toHaveLength(1);
  });

  it("unlinks the site and gives its logins back; Weaver keeps them", async () => {
    const token = fake.latestToken()!;
    expect([...token.connections].sort()).toEqual(["conn_1", "conn_3"]);
    expect(await unlinkSite(scope, deps, siteId)).toBe(true);
    expect(await listLinkedSites(scope)).toEqual([]);
    expect(await listAccounts(scope, box)).toEqual([]);
    expect(token.connections.size).toBe(0);
    expect(
      fake.calls
        .filter((c) => c.method === "DELETE")
        .map((c) => c.path)
        .sort(),
    ).toEqual(["/grant/connections/conn_1", "/grant/connections/conn_3"]);
    expect(fake.sites.has("site_1")).toBe(true);
    expect(fake.connections.has("conn_1")).toBe(true);
  });
});

describe("a website's logins after Weaver stops sharing them (review regressions)", () => {
  const fake = new FakeWeaver(box);
  const deps = { box, weaver: fake.server };

  async function setUp(key: string) {
    const user = await createTestUser(db);
    const ws = await createWorkspace(db, user.id, { key, name: key });
    const scope = new WorkspaceScope(db, ws.id);
    await fake.pair(scope, user.id);
    const link = async (connectionId: string) => {
      const started = await connectAccounts(scope, deps, user.id, { kind: "newSite" });
      fake.approve(fake.latestSession()!.id, [connectionId]);
      return connectStatus(scope, deps, started.sessionId, { wait: 0 });
    };
    return { user, scope, link };
  }

  it("answers not found for another site's login, and leaves its account alone", async () => {
    fake.addSite(fakeSite({ id: "s1", slug: "one" }));
    fake.addSite(fakeSite({ id: "s2", slug: "two" }));
    fake.addConnection(fakeConnection({ id: "c1", site: { id: "s1", slug: "one", name: "one" } }));
    fake.addConnection(fakeConnection({ id: "c2", site: { id: "s2", slug: "two", name: "two" } }));
    const { scope, link } = await setUp("other_site_login");
    const one = await link("c1");
    const two = await link("c2");
    await expect(
      checkSiteConnection(scope, box, fake.server, { id: one.siteId!, connectionId: "c2" }),
    ).rejects.toThrow(NotFoundError);
    expect((await getAccount(scope, box, two.accounts[0]!.id)).credentialType).toBe("weaver");
    // Weaver's own 404 (not shared any more) does mark it removed.
    fake.unshare("c2");
    await expect(
      checkSiteConnection(scope, box, fake.server, { id: two.siteId!, connectionId: "c2" }),
    ).rejects.toThrow(NotFoundError);
    expect((await getAccount(scope, box, two.accounts[0]!.id)).credentialType).toBe("removed");
  });

  it("shares a login again from the site, after Weaver stopped sharing all of them", async () => {
    fake.addSite(fakeSite({ id: "s9", slug: "nine" }));
    fake.addConnection(
      fakeConnection({ id: "c9", site: { id: "s9", slug: "nine", name: "nine" } }),
    );
    const { user, scope, link } = await setUp("not_shared");
    const done = await link("c9");
    const accountId = done.accounts[0]!.id;
    // As for every site right after the 0039 migration and a new pairing.
    fake.unshare("c9");
    const site = await getSite(scope, fake.server, done.siteId!);
    expect(site.weaverError).toMatch(/add a login/);
    await expect(
      checkSiteConnection(scope, box, fake.server, { id: site.id, connectionId: "c9" }),
    ).rejects.toThrow(NotFoundError);
    expect((await getAccount(scope, box, accountId)).credentialType).toBe("removed");

    // "Connect again" on the site's page is a website session for it.
    const again = await connectAccounts(scope, deps, user.id, { kind: "site", siteId: site.id });
    expect(fake.latestSession()!.want).toEqual({ kind: "site", site: "s9" });
    expect(fake.candidates(fake.latestSession()!.id).map((c) => c.id)).toEqual(["c9"]);
    fake.approve(fake.latestSession()!.id, ["c9"]);
    expect(await connectStatus(scope, deps, again.sessionId, { wait: 0 })).toMatchObject({
      status: "completed",
      siteId: site.id,
      accounts: [{ id: accountId }],
    });
    expect((await getAccount(scope, box, accountId)).credentialType).toBe("weaver");
    expect((await getSite(scope, fake.server, site.id)).weaverError).toBeNull();
  });
});
