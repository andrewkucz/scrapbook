/**
 * Sites (ADR 0033): definitions and their versions, login accounts and their sessions, HTTP
 * session checks, the AI proposer's limits, and workspace isolation. No browser and no live
 * calls: the bridge pipeline itself is tested end to end in apps/bridge.
 */
import { createTestDb } from "@scrapbook/db/testing";
import { schema } from "@scrapbook/db";
import type { AuthDefinition } from "@scrapbook/sites/definition";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { AccountCredentialResolver, createAccount, listAccounts, updateAccount } from "./accounts";
import { BridgeRegistry } from "./bridges";
import { createConnector, listConnectors } from "./connectors";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import type { JobRuntime } from "./jobs";
import { WorkspaceScope } from "./scope";
import { SecretBox } from "./secrets";
import { proposeSiteDefinition } from "./site-runner";
import { httpSessionCheck } from "./site-sessions";
import {
  activateSiteVersion,
  createSite,
  deleteSiteVersion,
  getSite,
  listSiteVersions,
  listSites,
  markVersionTested,
  saveSession,
  saveSiteVersion,
  siteAccounts,
  startSiteRun,
} from "./sites";
import { createTestUser } from "./test-helpers";
import { buildWorkspaceZip } from "./workspace-export";
import { restoreWorkspace } from "./workspace-restore";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

const box = new SecretBox(Buffer.alloc(32, 7).toString("base64"));
const jobs = { send: async () => "job" } as unknown as JobRuntime;
const START = "https://shop.example.com/";

const definition = (over: Partial<AuthDefinition> = {}): AuthDefinition => ({
  version: 1,
  strategy: "form",
  loginUrl: "https://shop.example.com/login",
  steps: [
    { op: "fill", target: { css: "#email" }, credential: "username" },
    { op: "fill", target: { css: "#password" }, credential: "password" },
    { op: "press", key: "Enter" },
  ],
  success: { urlExcludes: ["/login"] },
  check: { mode: "http", url: "https://shop.example.com/account", pattern: "sign out" },
  ...over,
});

const state = (cookies: { name: string; value: string }[] = [{ name: "sid", value: "s1" }]) => ({
  storageState: {
    cookies: cookies.map((c) => ({
      ...c,
      domain: "shop.example.com",
      path: "/",
      expires: -1,
      httpOnly: true,
      secure: true,
      sameSite: "Lax" as const,
    })),
    origins: [],
  },
  userAgent: "Test/1.0",
});

describe("sites", () => {
  let scope: WorkspaceScope;
  let other: WorkspaceScope;
  let siteId: string;

  beforeAll(async () => {
    const user = await createTestUser(db);
    scope = new WorkspaceScope(
      db,
      (await createWorkspace(db, user.id, { key: "sites_a", name: "A" })).id,
    );
    other = new WorkspaceScope(
      db,
      (await createWorkspace(db, user.id, { key: "sites_b", name: "B" })).id,
    );
    siteId = (await createSite(scope, { name: "Shop", startUrl: START, provider: "shop" })).id;
  });

  it("keeps sites apart from connectors and other workspaces", async () => {
    const site = await getSite(scope, siteId);
    expect(site).toMatchObject({
      provider: "shop",
      domains: ["shop.example.com"],
      activeVersion: null,
    });
    expect((await listConnectors(scope)).some((c) => c.id === siteId)).toBe(false);
    await expect(
      createSite(scope, { name: "Shop", startUrl: START, provider: "shop" }),
    ).rejects.toThrow(ConflictError);
    // Connectors and sites share provider keys: accounts find their site by it.
    await expect(
      createConnector(scope, {
        provider: "shop",
        name: "Shop hook",
        kind: "webhook",
        webhookUrl: "https://shop.example.com/hook",
      }),
    ).rejects.toThrow(ConflictError);
    await expect(getSite(other, siteId)).rejects.toThrow(NotFoundError);
    await expect(listSiteVersions(other, siteId)).rejects.toThrow(NotFoundError);
  });

  it("versions definitions and only activates tested ones", async () => {
    await expect(
      saveSiteVersion(scope, siteId, {
        definition: definition({ loginUrl: "https://evil.test/login" }),
      }),
    ).rejects.toThrow(/sign-in page/);
    const v1 = await saveSiteVersion(scope, siteId, { definition: definition() });
    const v2 = await saveSiteVersion(scope, siteId, {
      definition: definition({ success: { pattern: "sign out" } }),
    });
    expect([v1.version, v2.version]).toEqual([1, 2]);
    await expect(activateSiteVersion(scope, siteId, v1.id)).rejects.toThrow(ValidationError);

    // A successful sign-in marks it tested; the first tested version becomes active.
    await markVersionTested(scope, siteId, v1.id, crypto.randomUUID());
    expect((await getSite(scope, siteId)).activeVersion).toMatchObject({ id: v1.id });
    await activateSiteVersion(scope, siteId, v2.id, { force: true });
    const versions = await listSiteVersions(scope, siteId);
    expect(versions.find((v) => v.id === v1.id)?.status).toBe("retired");
    expect(versions.find((v) => v.id === v2.id)?.status).toBe("active");
    await expect(deleteSiteVersion(scope, siteId, v2.id)).rejects.toThrow();
  });

  it("keeps a login account's password from everything but the sign-in", async () => {
    const account = await createAccount(scope, box, {
      provider: "shop",
      label: "Me",
      credential: {
        type: "login",
        username: "me@shop.test",
        password: "s3cret-pw",
        totpSecret: "GEZDGNBVGY3TQOJQ",
      },
    });
    const listed = await listAccounts(scope, box, {});
    expect(JSON.stringify(listed)).not.toContain("s3cret-pw");
    expect(listed.find((a) => a.id === account.id)?.hint).toMatch(
      /me@shop.test.*password saved.*TOTP/,
    );

    // Omitted fields keep what's stored; a bad TOTP secret is refused.
    await updateAccount(scope, box, account.id, {
      credential: { type: "login", username: "me2@shop.test" },
    });
    await updateAccount(scope, box, account.id, { credential: { type: "login" } });
    const row = await scope.findById(schema.accounts, account.id);
    expect(box.open(row!.credentials)).toEqual({
      type: "login",
      username: "me2@shop.test",
      password: "s3cret-pw",
      totpSecret: "GEZDGNBVGY3TQOJQ",
    });
    await expect(
      updateAccount(scope, box, account.id, {
        credential: { type: "login", totpSecret: "not base32!" },
      }),
    ).rejects.toThrow(ValidationError);

    // Not signed in yet: requests fail loudly rather than going out unauthenticated.
    const resolver = new AccountCredentialResolver(scope, box);
    const ref = { workspaceId: scope.workspaceId, provider: "shop", accountId: account.id };
    await expect(resolver.resolve(ref)).rejects.toThrow(/isn't signed in/);

    await saveSession(scope, box, {
      siteId,
      accountId: account.id,
      state: state(),
      status: "authenticated",
      authVersionId: null,
      checkError: null,
      expiresAt: null,
    });
    const credential = await resolver.resolve(ref);
    expect(credential).toMatchObject({
      type: "session",
      domains: ["shop.example.com"],
      userAgent: "Test/1.0",
    });
    expect(JSON.stringify(credential)).not.toContain("s3cret-pw");
    expect((await siteAccounts(scope, box, siteId))[0]?.session).toMatchObject({
      status: "authenticated",
      cookieCount: 1,
    });

    // Another workspace can't use it.
    await expect(
      new AccountCredentialResolver(other, box).resolve({ ...ref, workspaceId: other.workspaceId }),
    ).rejects.toThrow(NotFoundError);
  });

  it("exports sites with their definitions, never their accounts or sessions", async () => {
    const { zip } = await buildWorkspaceZip(scope);
    const owner = await createTestUser(db);
    const { workspace } = await restoreWorkspace(db, owner.id, zip);
    const restored = new WorkspaceScope(db, workspace.id);
    const sites = await listSites(restored);
    expect(sites.map((s) => s.provider)).toEqual(["shop"]);
    const versions = await listSiteVersions(restored, sites[0]!.id);
    expect(versions.map((v) => [v.version, v.status])).toEqual([
      [2, "active"],
      [1, "retired"],
    ]);
    expect(sites[0]!.accountCount).toBe(0);
    expect(new TextDecoder().decode(zip)).not.toContain("s3cret-pw");
  });

  it("needs a connected bridge to sign in", async () => {
    const account = await createAccount(scope, box, {
      provider: "shop",
      label: "Bridge-less",
      credential: { type: "login", username: "x@shop.test", password: "pw" },
    });
    await expect(
      startSiteRun(
        scope,
        { siteId, kind: "login", accountId: account.id },
        { jobs, bridges: new BridgeRegistry() },
      ),
    ).rejects.toThrow(/No bridge is connected/);
  });
});

describe("HTTP session checks", () => {
  const check = definition().check;
  const domains = ["shop.example.com"];
  const run = (respond: (url: string, headers: Headers) => Response) =>
    httpSessionCheck({
      check,
      state: state(),
      domains,
      headers: {},
      fetch: async (url: string, init?: RequestInit) => respond(url, new Headers(init?.headers)),
    });

  it("sends the session and reads the page", async () => {
    let sent: Headers | null = null;
    const ok = await run((_u, h) => {
      sent = h;
      return new Response("<a href=/logout>Sign out</a>", { status: 200 });
    });
    expect(ok.outcome).toBe("authenticated");
    expect(sent!.get("cookie")).toBe("sid=s1");
    expect(sent!.get("user-agent")).toBe("Test/1.0");
  });

  it("tells expired from inconclusive", async () => {
    expect((await run(() => new Response("", { status: 401 }))).outcome).toBe("expired");
    expect((await run(() => new Response("<a>Log in</a>", { status: 200 }))).outcome).toBe(
      "expired",
    );
    const offSite = await run(
      () => new Response(null, { status: 302, headers: { location: "https://idp.test/login" } }),
    );
    expect(offSite).toMatchObject({
      outcome: "expired",
      detail: expect.stringContaining("idp.test"),
    });
    // Bot walls and outages keep the session.
    for (const status of [403, 429, 503]) {
      expect((await run(() => new Response("", { status }))).outcome).toBe("inconclusive");
    }
  });

  it("follows redirects on the site and keeps rotated cookies", async () => {
    const result = await run((url) =>
      url.endsWith("/account")
        ? new Response(null, {
            status: 302,
            headers: {
              location: "/account/home",
              "set-cookie": "sid=s2; Path=/; Secure; HttpOnly",
            },
          })
        : new Response("Sign out", { status: 200 }),
    );
    expect(result).toMatchObject({ outcome: "authenticated", cookiesChanged: true });
    expect(result.cookies.map((c) => c.value)).toEqual(["s2"]);
  });
});

describe("the AI proposer", () => {
  let scope: WorkspaceScope;
  let siteId: string;
  const llm = (proposal: unknown) => ({
    apiKey: "test",
    model: "test/model",
    fetch: async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(proposal) } }] }),
        {
          status: 200,
        },
      ),
  });
  const check = {
    urlExcludes: [],
    urlIncludes: null,
    selector: null,
    pattern: "sign out",
    cookie: null,
  };
  const proposal = (over: Record<string, unknown>) => ({
    strategy: "form",
    loginUrl: "https://shop.example.com/login",
    credentialDomains: [],
    steps: [
      {
        op: "fill",
        target: { by: "css", value: "#email", name: null },
        credential: "username",
        value: null,
        key: null,
        url: null,
        urlIncludes: null,
        optional: false,
        timeoutMs: null,
        reason: null,
      },
    ],
    success: { ...check, urlExcludes: ["/login"], pattern: null },
    check: { ...check, mode: "http", url: START, status: null },
    reason: "A plain form",
    ...over,
  });

  beforeAll(async () => {
    const user = await createTestUser(db);
    scope = new WorkspaceScope(
      db,
      (await createWorkspace(db, user.id, { key: "sites_ai", name: "AI" })).id,
    );
    siteId = (await createSite(scope, { name: "Shop", startUrl: START, provider: "shop" })).id;
  });

  it("needs an inspection to look at", async () => {
    await expect(
      proposeSiteDefinition(scope, siteId, {}, { llm: llm(proposal({})) }),
    ).rejects.toThrow(/Inspect/);
  });

  it("drafts from the inspection and never sends credentials to hosts it didn't see", async () => {
    await scope.insert(schema.siteRuns, {
      connectorId: siteId,
      kind: "inspect",
      status: "succeeded",
      observations: { pages: [{ role: "start", url: START, title: "Shop", outline: "…" }] },
    });
    const draft = await proposeSiteDefinition(scope, siteId, {}, { llm: llm(proposal({})) });
    expect(draft).toMatchObject({ source: "ai", status: "draft", note: "A plain form" });
    expect(draft.aiCallId).not.toBeNull();

    // A page told the model to use another domain: refused before it's saved.
    const injected = proposal({
      loginUrl: "https://evil.test/login",
      credentialDomains: ["evil.test"],
    });
    await expect(proposeSiteDefinition(scope, siteId, {}, { llm: llm(injected) })).rejects.toThrow(
      /evil.test/,
    );
    expect(await listSiteVersions(scope, siteId)).toHaveLength(1);
  });

  it("is refused without AI", async () => {
    await expect(proposeSiteDefinition(scope, siteId, {}, { llm: null })).rejects.toThrow(
      /AI isn't configured/,
    );
  });
});
