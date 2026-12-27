/** OAuth accounts through Scrape Weaver (ADR 0038): the app, the flow's return, the tokens. */
import { schema } from "@scrapbook/db";
import { createTestDb } from "@scrapbook/db/testing";
import { afterAll, describe, expect, it } from "vite-plus/test";

import { AccountCredentialResolver, listAccounts } from "./accounts";
import { createConnector, getConnector } from "./connectors";
import { ConflictError, ValidationError } from "./errors";
import { finishOAuth, setConnectorOAuth, startOAuth } from "./oauth";
import { WorkspaceScope } from "./scope";
import { SecretBox } from "./secrets";
import { createTestUser } from "./test-helpers";
import { FakeWeaver, fakeConnection } from "./weaver-fake";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
const box = new SecretBox(Buffer.alloc(32, 2).toString("base64"));
const APP = "http://app.test";

afterAll(async () => {
  await db.$client.end();
});

function oauthSpec() {
  return {
    openapi: "3.1.0",
    info: { title: "OAuth API", version: "1" },
    servers: [{ url: "https://api.oauth.test/v1" }],
    paths: { "/me": { get: { operationId: "me", responses: { "200": { description: "ok" } } } } },
    components: {
      securitySchemes: {
        oauth: {
          type: "oauth2",
          flows: {
            authorizationCode: {
              authorizationUrl: "https://oauth.test/authorize",
              tokenUrl: "https://oauth.test/token",
              scopes: { read: "Read", write: "Write" },
            },
          },
        },
      },
    },
  };
}

describe("OAuth accounts through Scrape Weaver", () => {
  it("sets up the app in Weaver, connects an account and asks for fresh tokens", async () => {
    const fake = new FakeWeaver();
    const user = await createTestUser(db);
    const ws = await createWorkspace(db, user.id, { key: "oauth_ws", name: "OAuth" });
    const scope = new WorkspaceScope(db, ws.id);
    const connector = await createConnector(scope, {
      name: "OAuth API",
      provider: "oapi",
      spec: oauthSpec(),
    });
    // Before the app exists, the redirect URI to register is Weaver's callback.
    expect((await getConnector(scope, connector.id, fake.weaver)).oauthRedirectUri).toBe(
      "https://weaver.test/api/oauth/callback",
    );

    // Endpoints and scopes come from the spec; the secret goes to Weaver only.
    await setConnectorOAuth(scope, fake.weaver, connector.id, {
      clientId: "cid",
      clientSecret: "shh",
    });
    const created = fake.calls.find((c) => c.method === "POST" && c.path === "/oauth-apps")!;
    expect(created.body).toMatchObject({
      clientId: "cid",
      clientSecret: "shh",
      authorizationUrl: "https://oauth.test/authorize",
      tokenUrl: "https://oauth.test/token",
      scopes: ["read", "write"],
      apiDomains: ["api.oauth.test"],
    });
    const [row] = await scope.findMany(schema.connectors);
    expect(JSON.stringify(row!.config)).not.toContain("shh");
    const shown = await getConnector(scope, connector.id, fake.weaver);
    expect(shown.oauth).toMatchObject({
      weaverAppId: "app_1",
      clientId: "cid",
      hasClientSecret: true,
    });

    // Editing updates the same app; an omitted secret is kept.
    await setConnectorOAuth(scope, fake.weaver, connector.id, { clientId: "cid2" });
    const patched = fake.calls.findLast((c) => c.method === "PATCH")!;
    expect(patched.path).toBe("/oauth-apps/app_1");
    expect(patched.body).not.toHaveProperty("clientSecret");
    expect(fake.apps.size).toBe(1);

    const { url } = await startOAuth(scope, box, fake.weaver, {
      connectorId: connector.id,
      label: "Main",
      userId: user.id,
      appUrl: APP,
    });
    const link = new URL(url);
    expect(link.searchParams.get("returnTo")).toBe(`${APP}/api/connect/oapi/return`);
    const state = link.searchParams.get("state")!;
    // The hub's state is sealed: Weaver only passes it back.
    expect(state).toMatch(/^v1\./);
    expect(state).not.toContain(ws.id);

    // Weaver stored the account and sends the browser back with its id.
    fake.addConnection(
      fakeConnection({
        id: "conn_oauth",
        kind: "oauth",
        label: "Main",
        app: { id: "app_1", slug: "x", name: "OAuth API" },
        scopes: ["read", "write"],
      }),
    );
    const done = (connectionId: string, userId = user.id, error: string | null = null) =>
      finishOAuth(db, box, fake.weaver, {
        provider: "oapi",
        state,
        connectionId,
        error,
        userId,
      });
    // A different user can't complete someone else's flow, and errors come back as such.
    await expect(done("conn_oauth", "someone")).rejects.toThrow(ValidationError);
    await expect(done("conn_oauth", user.id, "access_denied")).rejects.toThrow(/access_denied/);

    const finished = await done("conn_oauth");
    expect(finished).toMatchObject({ workspaceId: ws.id, connectorId: connector.id });
    // Coming back twice links it once.
    expect((await done("conn_oauth")).accountId).toBe(finished.accountId);

    const [account] = await listAccounts(scope, box);
    expect(account).toMatchObject({
      id: finished.accountId,
      provider: "oapi",
      label: "Main",
      credentialType: "weaver",
      connection: { id: "conn_oauth", kind: "oauth" },
      scopes: ["read", "write"],
    });
    const [stored] = await scope.findMany(schema.accounts);
    expect(box.open(stored!.credentials)).toEqual({
      type: "weaver",
      connectionId: "conn_oauth",
      kind: "oauth",
    });

    // Each use asks Weaver for the token; nothing is cached here.
    const resolver = new AccountCredentialResolver(scope, box, fake.weaver);
    const ref = { workspaceId: ws.id, provider: "oapi", accountId: finished.accountId };
    expect(await resolver.resolve(ref)).toMatchObject({ type: "oauth2", accessToken: "access-1" });
    expect(await resolver.resolve(ref)).toMatchObject({ type: "oauth2", accessToken: "access-2" });
    // Without Weaver, the account can't be used.
    await expect(new AccountCredentialResolver(scope, box, null).resolve(ref)).rejects.toThrow(
      ConflictError,
    );
  });

  it("refuses a connection of another app", async () => {
    const fake = new FakeWeaver();
    const user = await createTestUser(db);
    const ws = await createWorkspace(db, user.id, { key: "oauth_other", name: "Other" });
    const scope = new WorkspaceScope(db, ws.id);
    const connector = await createConnector(scope, {
      name: "OAuth API",
      provider: "oapi",
      spec: oauthSpec(),
    });
    await setConnectorOAuth(scope, fake.weaver, connector.id, { clientId: "cid" });
    const { url } = await startOAuth(scope, box, fake.weaver, {
      connectorId: connector.id,
      label: "Main",
      userId: user.id,
      appUrl: APP,
    });
    fake.addConnection(
      fakeConnection({ id: "conn_x", kind: "oauth", app: { id: "app_9", slug: "y", name: "Y" } }),
    );
    await expect(
      finishOAuth(db, box, fake.weaver, {
        provider: "oapi",
        state: new URL(url).searchParams.get("state")!,
        connectionId: "conn_x",
        error: null,
        userId: user.id,
      }),
    ).rejects.toThrow(/isn't an account of/);
  });

  it("rejects a tampered state", async () => {
    await expect(
      finishOAuth(db, box, null, {
        provider: "oapi",
        state: "v1.x.y.z",
        connectionId: "c",
        error: null,
        userId: "u",
      }),
    ).rejects.toThrow(/invalid/);
  });
});
