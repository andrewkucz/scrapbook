/**
 * Websites through Scrape Weaver (ADR 0038): linking a site, its logins as accounts, its
 * capabilities as actions, importers and enrichers, and API requests through the proxy.
 * Weaver is faked behind `fetch`; no live calls.
 */
import { createTestDb } from "@scrapbook/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { AccountCredentialResolver, linkConnection, listAccounts } from "./accounts";
import { listConnectorActions } from "./connectors";
import { createDestination, deleteDestination, sendToDestination } from "./destinations";
import { createEnricher, searchEnrichment } from "./enrichers";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { createImporter, startImport } from "./importers";
import { createRecord, listRecords } from "./records";
import { WorkspaceScope } from "./scope";
import { SecretBox } from "./secrets";
import {
  getSite,
  linkSite,
  listLinkedSites,
  listSites,
  listWeaverSites,
  signInSiteConnection,
  siteCapabilities,
  siteConnections,
  unlinkSite,
} from "./sites";
import { createTestUser } from "./test-helpers";
import { createType } from "./types";
import { FakeWeaver, fakeCapability, fakeConnection, fakeSite } from "./weaver-fake";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
const box = new SecretBox(Buffer.alloc(32, 3).toString("base64"));
afterAll(() => db.$client.end());

describe("websites through Scrape Weaver", () => {
  const fake = new FakeWeaver();
  const weaver = fake.weaver;
  let scope: WorkspaceScope;
  let siteId: string;
  let accountId: string;
  let typeId: string;

  beforeAll(async () => {
    const user = await createTestUser(db);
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
    fake.addConnection(
      fakeConnection({
        id: "conn_1",
        label: "Ann",
        site: { id: "site_1", slug: "shelf", name: "Shelf" },
        domains: ["shelf.example.com"],
      }),
    );
    fake.addConnection(
      fakeConnection({ id: "conn_2", site: { id: "site_2", slug: "other", name: "other" } }),
    );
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

  it("links a Weaver site and shows what Weaver says about it", async () => {
    const available = await listWeaverSites(scope, weaver);
    expect(available).toMatchObject({ configured: true, url: "https://weaver.test" });
    expect(available.sites.map((s) => [s.slug, s.linkedId])).toEqual([
      ["shelf", null],
      ["other", null],
    ]);
    expect(await listWeaverSites(scope, null)).toEqual({ configured: false, url: null, sites: [] });
    await expect(linkSite(scope, null, { weaverSite: "shelf" })).rejects.toThrow(ConflictError);
    await expect(linkSite(scope, weaver, { weaverSite: "nope" })).rejects.toThrow(NotFoundError);

    const site = await linkSite(scope, weaver, { weaverSite: "shelf" });
    siteId = site.id;
    expect(site).toMatchObject({
      provider: "shelf",
      name: "Shelf",
      weaverSiteId: "site_1",
      domains: ["shelf.example.com"],
      weaverUrl: "https://weaver.test/sites/site_1",
      live: { capabilities: 3, connections: { total: 1, ready: 1 } },
    });
    await expect(linkSite(scope, weaver, { weaverSite: "site_1" })).rejects.toThrow(
      /already linked/,
    );
    expect((await listWeaverSites(scope, weaver)).sites[0]!.linkedId).toBe(siteId);

    // The map's list doesn't ask Weaver; the Websites page does, once.
    const before = fake.calls.length;
    expect(await listLinkedSites(scope)).toMatchObject([{ id: siteId, live: null }]);
    expect(fake.calls.length).toBe(before);
    expect(await listSites(scope, weaver)).toMatchObject([
      { id: siteId, live: { capabilities: 3 } },
    ]);
    expect(fake.calls.length).toBe(before + 1);
    expect(await listSites(scope, null)).toMatchObject([
      { id: siteId, live: null, weaverError: expect.stringContaining("SCRAPE_WEAVER_URL") },
    ]);

    // A change in Weaver is copied here when the site is opened.
    fake.sites.get("site_1")!.domains = ["shelf.example.com", "api.shelf.example.com"];
    expect((await getSite(scope, weaver, siteId)).domains).toContain("api.shelf.example.com");
    expect((await listLinkedSites(scope))[0]!.domains).toContain("api.shelf.example.com");

    const capabilities = await siteCapabilities(scope, weaver, siteId);
    expect(capabilities.map((c) => c.actionId)).toEqual([
      "site:shelf:books",
      "site:shelf:find",
      "site:shelf:add",
    ]);
  });

  it("links the site's logins as accounts, never another site's", async () => {
    await expect(
      linkConnection(scope, box, weaver, { provider: "shelf", connectionId: "conn_2" }),
    ).rejects.toThrow(ValidationError);
    const account = await linkConnection(scope, box, weaver, {
      provider: "shelf",
      connectionId: "conn_1",
    });
    accountId = account.id;
    expect(account).toMatchObject({
      label: "Ann",
      credentialType: "weaver",
      connection: { id: "conn_1", kind: "site" },
    });
    expect(
      (await linkConnection(scope, box, weaver, { provider: "shelf", connectionId: "conn_1" })).id,
    ).toBe(accountId);
    expect(await listAccounts(scope, box)).toHaveLength(1);

    expect(await siteConnections(scope, box, weaver, siteId)).toMatchObject([
      { id: "conn_1", label: "Ann", status: "ready", accountId, accountLabel: "Ann" },
    ]);
    expect(
      await signInSiteConnection(scope, weaver, { id: siteId, connectionId: "conn_1" }),
    ).toMatchObject({ url: "https://weaver.test/runs/run_1", status: "running" });
    await expect(
      signInSiteConnection(scope, weaver, { id: siteId, connectionId: "conn_2" }),
    ).rejects.toThrow(NotFoundError);
  });

  it("runs capabilities as destination actions, as the account's login", async () => {
    const site = (await listLinkedSites(scope))[0]!;
    const actions = await listConnectorActions(scope, site.id, { weaver });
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
      { weaver },
    );
    const deps = { box, weaver };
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
    await expect(unlinkSite(scope, site.id)).rejects.toThrow(/destination/);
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
        { weaver },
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
      { weaver },
    );
    const run = await startImport(scope, { id: importer.id }, { box, weaver });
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
      { weaver },
    );
    const record = await createRecord(scope, { typeId, data: { title: "Emma" } });
    const found = await searchEnrichment(
      scope,
      { id: enricher.id, recordId: record.id },
      { box, weaver },
    );
    expect(found.candidates.map((c) => [c.id, c.title])).toEqual([["b9", "Found Emma"]]);
  });

  it("sends an API request with a website login through Weaver's proxy, on its domains only", async () => {
    const proxied: { connection: string; url: string; headers: Record<string, string> }[] = [];
    fake.proxy = (connection, request) => {
      proxied.push({ connection: connection.id, url: request.url, headers: request.headers ?? {} });
      return { status: 200, body: JSON.stringify([{ title: "Proxied", pages: 1 }]) };
    };
    const resolver = new AccountCredentialResolver(scope, box, weaver);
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
      { weaver },
    );
    const run = await startImport(scope, { id: importer.id }, { box, weaver });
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
      { weaver },
    );
    await expect(startImport(scope, { id: elsewhere.id }, { box, weaver })).rejects.toThrow(
      ValidationError,
    );
    expect(proxied).toHaveLength(1);
  });

  it("unlinks the site and its accounts; Weaver keeps them", async () => {
    expect(await unlinkSite(scope, siteId)).toBe(true);
    expect(await listLinkedSites(scope)).toEqual([]);
    expect(await listAccounts(scope, box)).toEqual([]);
    expect(fake.sites.has("site_1")).toBe(true);
    expect(fake.connections.has("conn_1")).toBe(true);
  });
});
