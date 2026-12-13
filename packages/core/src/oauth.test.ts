import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { schema } from "@scrapbook/db";
import { createTestDb } from "@scrapbook/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { AccountCredentialResolver, listAccounts } from "./accounts";
import { createConnector } from "./connectors";
import { ValidationError } from "./errors";
import {
  accountRefreshJob,
  finishOAuth,
  oauthRefresher,
  setConnectorOAuth,
  startOAuth,
} from "./oauth";
import { WorkspaceScope } from "./scope";
import { SecretBox } from "./secrets";
import { createTestUser } from "./test-helpers";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
const box = new SecretBox(Buffer.alloc(32, 2).toString("base64"));
const APP = "http://app.test";

/** A local OAuth token endpoint: issues short-lived tokens and counts refreshes. */
let server: Server;
let base = "";
const requests: URLSearchParams[] = [];
let issued = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      const params = new URLSearchParams(body);
      requests.push(params);
      issued++;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          access_token: `access-${issued}`,
          refresh_token:
            params.get("grant_type") === "authorization_code" ? "refresh-1" : undefined,
          token_type: "Bearer",
          // The first token is already about to expire, so the next use refreshes it.
          expires_in: issued === 1 ? 30 : 3600,
          scope: "read write",
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  await db.$client.end();
});

function oauthSpec() {
  return {
    openapi: "3.1.0",
    info: { title: "OAuth API", version: "1" },
    servers: [{ url: `${base}/api` }],
    paths: { "/me": { get: { operationId: "me", responses: { "200": { description: "ok" } } } } },
    components: {
      securitySchemes: {
        oauth: {
          type: "oauth2",
          flows: {
            authorizationCode: {
              authorizationUrl: `${base}/authorize`,
              tokenUrl: `${base}/token`,
              scopes: { read: "Read", write: "Write" },
            },
          },
        },
      },
    },
  };
}

describe("OAuth accounts", () => {
  it("connects an account through the authorization code flow and refreshes it", async () => {
    const user = await createTestUser(db);
    const ws = await createWorkspace(db, user.id, { key: "oauth_ws", name: "OAuth" });
    const scope = new WorkspaceScope(db, ws.id);
    const connector = await createConnector(scope, {
      name: "OAuth API",
      provider: "oapi",
      spec: oauthSpec(),
    });

    // Endpoints and scopes come from the spec; the secret is stored sealed.
    await setConnectorOAuth(scope, box, connector.id, { clientId: "cid", clientSecret: "shh" });
    const [row] = await scope.findMany(schema.connectors);
    expect(JSON.stringify(row!.config)).not.toContain("shh");

    const { url } = await startOAuth(scope, box, {
      connectorId: connector.id,
      label: "Main",
      userId: user.id,
      appUrl: APP,
    });
    const auth = new URL(url);
    expect(auth.origin + auth.pathname).toBe(`${base}/authorize`);
    expect(auth.searchParams.get("client_id")).toBe("cid");
    expect(auth.searchParams.get("redirect_uri")).toBe(`${APP}/api/connect/oapi/callback`);
    expect(auth.searchParams.get("code_challenge_method")).toBe("S256");
    expect(auth.searchParams.get("scope")).toBe("read write");
    const state = auth.searchParams.get("state")!;

    // A different user can't complete someone else's flow.
    await expect(
      finishOAuth(db, box, { provider: "oapi", state, code: "c", userId: "someone", appUrl: APP }),
    ).rejects.toThrow(ValidationError);

    const done = await finishOAuth(db, box, {
      provider: "oapi",
      state,
      code: "the-code",
      userId: user.id,
      appUrl: APP,
    });
    const exchange = requests.at(-1)!;
    expect(exchange.get("grant_type")).toBe("authorization_code");
    expect(exchange.get("code")).toBe("the-code");
    expect(exchange.get("code_verifier")).toBeTruthy();

    const [account] = await listAccounts(scope, box);
    expect(account).toMatchObject({
      id: done.accountId,
      provider: "oapi",
      label: "Main",
      credentialType: "oauth2",
      scopes: ["read", "write"],
    });

    // The token expires in 30s, inside the refresh margin: resolving refreshes it.
    const resolver = new AccountCredentialResolver(scope, box, oauthRefresher(scope, box));
    const credential = await resolver.resolve({
      workspaceId: ws.id,
      provider: "oapi",
      accountId: done.accountId,
    });
    expect(credential).toMatchObject({ type: "oauth2", accessToken: "access-2" });
    expect(requests.at(-1)!.get("grant_type")).toBe("refresh_token");
    expect(requests.at(-1)!.get("refresh_token")).toBe("refresh-1");
    // The refresh token is kept even though the refresh response didn't include one.
    expect(JSON.stringify(credential)).not.toContain("refresh-1");

    // Fresh tokens aren't refreshed again; the cron job skips them too.
    const again = await resolver.resolve({
      workspaceId: ws.id,
      provider: "oapi",
      accountId: done.accountId,
    });
    expect(again).toMatchObject({ accessToken: "access-2" });
    const job = accountRefreshJob(db, box);
    expect(await job.handler({ data: {} } as never)).toEqual({ refreshed: 0, failed: 0 });
  });

  it("rejects a tampered state", async () => {
    await expect(
      finishOAuth(db, box, {
        provider: "oapi",
        state: "v1.x.y.z",
        code: "c",
        userId: "u",
        appUrl: APP,
      }),
    ).rejects.toThrow(/invalid/);
  });
});
