/**
 * The sign-in pipeline and site capabilities end to end (ADR 0032, 0033, 0035): the hub's
 * runner drives a real Chromium
 * through the bridge's command handling, against a sign-in site on localhost. The hub and the
 * bridge are linked in memory instead of over a WebSocket. Skipped when Chromium isn't installed
 * (`pnpm --filter scrapbridge install-browser`).
 */
import { existsSync } from "node:fs";

import {
  AccountCredentialResolver,
  BridgeRegistry,
  type JobRuntime,
  SecretBox,
  WorkspaceScope,
  checkAccountSession,
  controlSiteRun,
  createAccount,
  createBridgeToken,
  createSite,
  createWorkspace,
  fetchImportSource,
  getSiteRun,
  listSiteCapabilities,
  listSiteVersions,
  resolveBridgeToken,
  runSiteCapability,
  saveCapabilityVersion,
  testCapabilityVersion,
  runSiteRun,
  siteAccounts,
  startSiteRun,
} from "@scrapbook/core";
import { createTestUser } from "@scrapbook/core/test-helpers";
import { schema } from "@scrapbook/db";
import { createTestDb } from "@scrapbook/db/testing";
import { BRIDGE_PROTOCOL, parseHubMessage } from "@scrapbook/sites/protocol";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { answerCommand } from "./client";
import { BrowserController } from "./controller";
import { type FixtureSite, startFixtureSite } from "./fixture-site";
import { silentLogger } from "./log";

const hasChromium = (() => {
  try {
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();

const EMAIL = "reader@fixture.test";
const PASSWORD = "correct horse battery staple";
const box = new SecretBox(Buffer.alloc(32, 11).toString("base64"));
const jobs = { send: async () => "job" } as unknown as JobRuntime;

describe.skipIf(!hasChromium)("bridge sign-in pipeline", () => {
  const db = createTestDb();
  const controller = new BrowserController({ headless: true, allowPrivate: true });
  const bridges = new BridgeRegistry();
  const deps = { box, bridges, pollMs: 150, settleMs: 1_500, waitMs: 20_000 };
  let scope: WorkspaceScope;
  let site: FixtureSite;

  /** Links the hub's registry to the controller the way the WebSocket would. */
  async function connect(workspaceId: string, userId: string) {
    const created = await createBridgeToken(new WorkspaceScope(db, workspaceId), userId, {
      name: "Test bridge",
    });
    const identity = await resolveBridgeToken(db, created.token);
    if (!identity) throw new Error("token didn't resolve");
    const conn = bridges.connect(
      identity,
      {
        send(text) {
          const message = parseHubMessage(text);
          if (message?.t !== "cmd") return;
          void answerCommand(controller, silentLogger, message.id, message.cmd).then((reply) =>
            conn.receive(JSON.stringify(reply)),
          );
        },
        close() {},
      },
      { heartbeatMs: 0 },
    );
    controller.onEvent((event) => conn.receive(JSON.stringify({ t: "event", event })));
    conn.receive(
      JSON.stringify({
        t: "hello",
        protocol: BRIDGE_PROTOCOL,
        version: "test",
        browser: "chromium",
        headless: true,
        platform: "test",
      }),
    );
  }

  async function waitFor(runId: string, status: string) {
    for (let i = 0; i < 200; i++) {
      const run = await getSiteRun(scope, runId);
      if (run.status === status) return run;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`run never reached ${status}`);
  }

  beforeAll(async () => {
    site = await startFixtureSite({ email: EMAIL, password: PASSWORD });
    const user = await createTestUser(db);
    const ws = await createWorkspace(db, user.id, { key: "bridge_e2e", name: "Bridge" });
    scope = new WorkspaceScope(db, ws.id);
    await connect(ws.id, user.id);
  }, 60_000);

  afterAll(async () => {
    await controller.shutdown();
    await site.close();
    await db.$client.end();
  });

  let siteId: string;
  let accountId: string;

  it("inspects a site and drafts a sign-in definition", async () => {
    const created = await createSite(scope, {
      name: "Fixture",
      startUrl: site.url,
      provider: "fixture",
    });
    siteId = created.id;
    expect(created.domains).toEqual(["localhost"]);
    const run = await startSiteRun(
      scope,
      { siteId, kind: "inspect", useAi: false },
      { jobs, bridges },
    );
    await runSiteRun(scope, run.id, deps);
    const done = await getSiteRun(scope, run.id);
    expect(done.error).toBeNull();
    expect(done.status).toBe("succeeded");
    const [draft] = await listSiteVersions(scope, siteId);
    expect(draft).toMatchObject({ source: "detected", status: "draft", issues: [] });
    expect(draft!.definition).toMatchObject({ strategy: "form", loginUrl: `${site.url}/login` });
    expect(JSON.stringify(draft!.definition.steps)).toContain('"credential":"password"');
  }, 60_000);

  it("signs in with the draft, keeps the session and activates the draft", async () => {
    accountId = (
      await createAccount(scope, box, {
        provider: "fixture",
        label: "Reader",
        credential: { type: "login", username: EMAIL, password: PASSWORD },
      })
    ).id;
    const [draft] = await listSiteVersions(scope, siteId);
    const run = await startSiteRun(
      scope,
      { siteId, kind: "login", accountId, versionId: draft!.id },
      { jobs, bridges },
    );
    await runSiteRun(scope, run.id, deps);
    const done = await getSiteRun(scope, run.id);
    expect(done.error).toBeNull();
    expect(done.status).toBe("succeeded");
    // One submission: sign-ins are never retried.
    expect(site.attempts).toBe(1);

    const [version] = await listSiteVersions(scope, siteId);
    expect(version).toMatchObject({ status: "active", testRunId: run.id });
    const [account] = await siteAccounts(scope, box, siteId);
    expect(account!.session).toMatchObject({ status: "authenticated", cookieCount: 1 });

    // Nothing the run recorded holds the password, and the stored session is sealed.
    expect(JSON.stringify(done)).not.toContain(PASSWORD);
    const rows = await db.select().from(schema.siteSessions);
    const row = rows.find((r) => r.accountId === accountId);
    expect(row!.state).not.toContain("sid");
  }, 60_000);

  it("lets HTTP pipelines use the session, never the password", async () => {
    const credential = await new AccountCredentialResolver(scope, box).resolve({
      workspaceId: scope.workspaceId,
      provider: "fixture",
      accountId,
    });
    expect(credential.type).toBe("session");
    expect(JSON.stringify(credential)).not.toContain(PASSWORD);

    const text = await fetchImportSource(
      scope,
      { source: { url: `${site.url}/api/items` }, accountId },
      { box },
    );
    expect(JSON.parse(text)).toHaveLength(2);
    await expect(
      fetchImportSource(
        scope,
        { source: { url: "https://elsewhere.example/api" }, accountId },
        { box },
      ),
    ).rejects.toThrow(/can't be sent to elsewhere.example/);
  });

  it("notices when the site ends the session", async () => {
    site.expireSessions();
    const account = await checkAccountSession(scope, siteId, accountId, { box, bridges });
    expect(account.session?.status).toBe("expired");
    await expect(
      fetchImportSource(scope, { source: { url: `${site.url}/api/items` }, accountId }, { box }),
    ).rejects.toThrow(/expired|sign in/i);
  });

  it("hands over at a CAPTCHA, submits once, and can be cancelled", async () => {
    const guarded = await startFixtureSite({ email: EMAIL, password: PASSWORD, captcha: true });
    try {
      const created = await createSite(scope, {
        name: "Guarded",
        startUrl: guarded.url,
        provider: "guarded",
        definition: {
          version: 1,
          strategy: "form",
          loginUrl: `${guarded.url}/login`,
          steps: [
            { op: "fill", target: { label: "Email" }, credential: "username" },
            { op: "fill", target: { css: "#password" }, credential: "password" },
            { op: "click", target: { role: "button", name: "Sign in" } },
          ],
          success: { urlExcludes: ["/login"] },
          check: { mode: "http", url: `${guarded.url}/api/me`, status: 200 },
        },
      });
      const guardedAccount = await createAccount(scope, box, {
        provider: "guarded",
        label: "Reader",
        credential: { type: "login", username: EMAIL, password: PASSWORD },
      });
      const [draft] = await listSiteVersions(scope, created.id);
      const run = await startSiteRun(
        scope,
        { siteId: created.id, kind: "login", accountId: guardedAccount.id, versionId: draft!.id },
        { jobs, bridges },
      );
      const finished = runSiteRun(scope, run.id, deps);
      const waiting = await waitFor(run.id, "waiting");
      expect(waiting.waitingFor).toMatch(/CAPTCHA/);
      await controlSiteRun(scope, run.id, "cancel");
      await finished;
      expect((await getSiteRun(scope, run.id)).status).toBe("cancelled");
      expect(guarded.attempts).toBe(1);
    } finally {
      await guarded.close();
    }
  }, 60_000);

  it("waits for a code and finishes once the person enters it", async () => {
    const twoStep = await startFixtureSite({ email: EMAIL, password: PASSWORD, code: "424242" });
    try {
      const created = await createSite(scope, {
        name: "Two step",
        startUrl: twoStep.url,
        provider: "two_step",
      });
      const account = await createAccount(scope, box, {
        provider: "two_step",
        label: "Reader",
        credential: { type: "login", username: EMAIL, password: PASSWORD },
      });
      const inspect = await startSiteRun(
        scope,
        { siteId: created.id, kind: "inspect", useAi: false },
        { jobs, bridges },
      );
      await runSiteRun(scope, inspect.id, deps);
      const [draft] = await listSiteVersions(scope, created.id);
      const run = await startSiteRun(
        scope,
        { siteId: created.id, kind: "login", accountId: account.id, versionId: draft!.id },
        { jobs, bridges },
      );
      const finished = runSiteRun(scope, run.id, deps);
      const waiting = await waitFor(run.id, "waiting");
      expect(waiting.waitingFor).toMatch(/code/i);
      // The person types the code in the window.
      const session = `run-${run.id}`;
      await controller.run({
        op: "fill",
        session,
        target: { label: "Verification code" },
        value: "424242",
      });
      await controller.run({
        op: "press",
        session,
        key: "Enter",
        target: { label: "Verification code" },
      });
      await finished;
      const done = await getSiteRun(scope, run.id);
      expect(done.error).toBeNull();
      expect(done.status).toBe("succeeded");
    } finally {
      await twoStep.close();
    }
  }, 60_000);
  describe("site capabilities", () => {
    let shelf: FixtureSite;
    let shelfId: string;
    let reader: string;

    beforeAll(async () => {
      shelf = await startFixtureSite({ email: EMAIL, password: PASSWORD });
      shelfId = (await createSite(scope, { name: "Shelf", startUrl: shelf.url, provider: "shelf" }))
        .id;
      reader = (
        await createAccount(scope, box, {
          provider: "shelf",
          label: "Reader",
          credential: { type: "login", username: EMAIL, password: PASSWORD },
        })
      ).id;
      const inspect = await startSiteRun(
        scope,
        { siteId: shelfId, kind: "inspect", useAi: false },
        { jobs, bridges },
      );
      await runSiteRun(scope, inspect.id, deps);
      const [draft] = await listSiteVersions(scope, shelfId);
      const login = await startSiteRun(
        scope,
        { siteId: shelfId, kind: "login", accountId: reader, versionId: draft!.id },
        { jobs, bridges },
      );
      await runSiteRun(scope, login.id, deps);
      expect((await getSiteRun(scope, login.id)).status).toBe("succeeded");
    }, 60_000);

    afterAll(() => shelf.close());

    it("records a task, detects its request and tests the draft", async () => {
      const run = await startSiteRun(
        scope,
        {
          siteId: shelfId,
          kind: "record",
          accountId: reader,
          url: `${shelf.url}/items`,
          useAi: false,
        },
        { jobs, bridges },
      );
      const finished = runSiteRun(scope, run.id, deps);
      const waiting = await waitFor(run.id, "waiting");
      expect(waiting.waitingFor).toMatch(/Done/);
      // The page loads its list from the API; give it a moment, then press Done.
      await new Promise((r) => setTimeout(r, 1_000));
      await controlSiteRun(scope, run.id, "confirm");
      await finished;
      const done = await getSiteRun(scope, run.id);
      expect(done.error).toBeNull();
      expect(done.status).toBe("succeeded");
      // The recording never holds the session cookie or the password.
      const recorded = JSON.stringify(done);
      expect(recorded).not.toContain(PASSWORD);
      const sid = (await new AccountCredentialResolver(scope, box).resolve({
        workspaceId: scope.workspaceId,
        provider: "shelf",
        accountId: reader,
      })) as { cookies: { name: string; value: string }[] };
      expect(recorded).not.toContain(sid.cookies.find((c) => c.name === "sid")!.value);

      const caps = await listSiteCapabilities(scope, shelfId);
      const detected = caps.flatMap((c) => c.versions).find((v) => v.source === "detected");
      expect(detected, JSON.stringify(caps.map((c) => c.key))).toBeTruthy();
      expect(detected!.definition.execution).toMatchObject({
        kind: "http",
        request: { method: "GET", url: `${shelf.url}/api/items` },
      });

      const test = await testCapabilityVersion(
        scope,
        { siteId: shelfId, versionId: detected!.id, accountId: reader, input: {} },
        { box, bridges, paceMs: 0 },
      );
      expect(test.error).toBeNull();
      const [after] = (await listSiteCapabilities(scope, shelfId)).filter(
        (c) => c.key === detected!.key,
      );
      expect(after!.active?.id).toBe(detected!.id);
    }, 60_000);

    it("runs a browser capability that extracts a list", async () => {
      const version = await saveCapabilityVersion(scope, shelfId, {
        definition: {
          version: 1,
          key: "catalog.list",
          name: "Catalog",
          effect: "read",
          input: { type: "object", properties: {} },
          output: {
            type: "array",
            items: {
              type: "object",
              properties: { title: { type: "string" } },
              required: ["title"],
            },
          },
          execution: {
            kind: "browser",
            url: `${shelf.url}/catalog`,
            steps: [
              {
                op: "extract",
                name: "rows",
                container: "li.product",
                fields: [
                  { name: "title", css: "h2" },
                  { name: "link", css: "a", attribute: "href" },
                ],
              },
            ],
            output: "[extracted.rows.{'title': title, 'link': link}]",
          },
        },
      });
      const test = await testCapabilityVersion(
        scope,
        { siteId: shelfId, versionId: version.id, accountId: reader, input: {} },
        { box, bridges, paceMs: 0 },
      );
      expect(test.error).toBeNull();
      const output = await runSiteCapability(
        scope,
        { provider: "shelf", key: "catalog.list", accountId: reader, input: {} },
        { box, bridges, paceMs: 0 },
      );
      expect(output).toEqual([
        { title: "First", link: `${shelf.url}/catalog/1` },
        { title: "Second", link: `${shelf.url}/catalog/2` },
      ]);
    }, 60_000);
  });
});
