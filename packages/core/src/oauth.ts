/**
 * OAuth accounts (ADR 0012, 0038), through Scrape Weaver. Weaver runs the authorization-code
 * flow with PKCE, keeps the client secret and the tokens, and refreshes them; the hub keeps a
 * copy of the app's settings on the connector (`config.oauth`) and, per account, only the
 * Weaver connection id.
 *
 * - **Setting up the app** creates or updates it in Weaver. Endpoints and scopes default to the
 *   spec's `oauth2` security scheme; the proxy's API domains default to the connector's host.
 * - **Connecting** asks Weaver for an authorization link. The hub's own state (workspace,
 *   connector, user, label, expiry) travels sealed through Weaver and back to
 *   `/api/connect/<provider>/return`, which checks it belongs to the signed-in user and links
 *   the new connection as an account.
 * - **Using** an account asks Weaver for a fresh access token each time (`connections.token`).
 */
import { securitySchemesOf } from "@scrapbook/connectors";
import { schema } from "@scrapbook/db";
import type { Database } from "@scrapbook/db";
import { randomBytes } from "node:crypto";

import { linkConnection } from "./accounts";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { WorkspaceScope } from "./scope";
import type { SecretBox } from "./secrets";
import { type Weaver, type WeaverOAuthApp, WeaverError, requireWeaver, viaWeaver } from "./weaver";

type ConnectorRow = typeof schema.connectors.$inferSelect;

/** The hub's copy of the connector's OAuth app in Weaver; the secret stays in Weaver. */
export type OAuthAppLink = {
  weaverAppId: string;
  clientId: string;
  hasClientSecret: boolean;
  authorizationUrl: string;
  tokenUrl: string;
  scopes: string[];
  redirectUri: string;
};

const STATE_TTL_MS = 10 * 60 * 1000;

/** Where the browser comes back to after Weaver has stored the new connection. */
export function oauthReturnUri(appUrl: string, provider: string): string {
  return `${appUrl.replace(/\/$/, "")}/api/connect/${encodeURIComponent(provider)}/return`;
}

/** The redirect URI to register with the provider: Weaver's OAuth callback. */
export function oauthRedirectUriFor(row: ConnectorRow, weaver: Weaver | null): string | null {
  return oauthConfigOf(row)?.redirectUri ?? (weaver ? `${weaver.url}/api/oauth/callback` : null);
}

export function oauthConfigOf(row: ConnectorRow): OAuthAppLink | null {
  const oauth = (row.config as { oauth?: Partial<OAuthAppLink> }).oauth;
  return oauth?.weaverAppId && oauth.clientId ? (oauth as OAuthAppLink) : null;
}

/** The spec's first authorization-code scheme, used as defaults. */
function specOAuth(row: ConnectorRow) {
  if (!row.spec) return null;
  for (const s of securitySchemesOf(row.spec)) {
    if (s.credential?.type === "oauth2" && s.credential.authorizationUrl) return s.credential;
  }
  return null;
}

/** The host the connector's actions go to: where the proxy may send its tokens. */
function apiDomainOf(row: ConnectorRow): string | null {
  const config = row.config as { baseUrl?: string | null };
  const servers = (row.spec as { servers?: { url?: string }[] } | null)?.servers;
  for (const candidate of [config.baseUrl, servers?.[0]?.url]) {
    try {
      if (candidate) return new URL(candidate).hostname;
    } catch {
      // A relative or broken server URL: try the next one.
    }
  }
  return null;
}

const linkOf = (app: WeaverOAuthApp): OAuthAppLink => ({
  weaverAppId: app.id,
  clientId: app.clientId,
  hasClientSecret: app.hasClientSecret,
  authorizationUrl: app.authorizationUrl,
  tokenUrl: app.tokenUrl,
  scopes: app.scopes,
  redirectUri: app.redirectUri,
});

export async function setConnectorOAuth(
  scope: WorkspaceScope,
  weaverConfig: Weaver | null | undefined,
  connectorId: string,
  input: {
    clientId: string;
    /** Omit to keep the stored secret; null to remove it. */
    clientSecret?: string | null;
    authorizationUrl?: string | null;
    tokenUrl?: string | null;
    scopes?: string[] | null;
  } | null,
): Promise<void> {
  const row = await scope.findById(schema.connectors, connectorId);
  if (!row || row.kind === "site") throw new NotFoundError("Connector not found");
  const config = { ...(row.config as Record<string, unknown>) };
  if (!input) {
    // Only the link goes: Weaver keeps the app, and the accounts connected with it.
    delete config.oauth;
    await scope.update(schema.connectors, connectorId, { config });
    return;
  }
  const weaver = requireWeaver(weaverConfig);
  const current = oauthConfigOf(row);
  const fromSpec = specOAuth(row);
  const authorizationUrl =
    input.authorizationUrl || current?.authorizationUrl || fromSpec?.authorizationUrl;
  const tokenUrl = input.tokenUrl || current?.tokenUrl || fromSpec?.tokenUrl;
  if (!authorizationUrl || !tokenUrl) {
    throw new ValidationError(
      "The spec has no OAuth endpoints; enter the authorization and token URLs",
      [{ field: authorizationUrl ? "tokenUrl" : "authorizationUrl", message: "Required" }],
    );
  }
  const apiDomain = apiDomainOf(row);
  const settings = {
    name: row.name,
    clientId: input.clientId,
    ...(input.clientSecret === undefined ? {} : { clientSecret: input.clientSecret || null }),
    authorizationUrl,
    tokenUrl,
    scopes: input.scopes ?? current?.scopes ?? fromSpec?.scopes ?? [],
    // Most providers only return a refresh token when asked for offline access.
    authParams: { access_type: "offline", prompt: "consent" },
    ...(apiDomain ? { apiDomains: [apiDomain] } : {}),
  };
  let app: WeaverOAuthApp | null = null;
  if (current) {
    try {
      app = await weaver.client.oauthApps.update(current.weaverAppId, settings);
    } catch (e) {
      // Deleted in Weaver: make it again below.
      if (!(e instanceof WeaverError && e.code === "NOT_FOUND")) throw e;
    }
  }
  app ??= await viaWeaver(() =>
    weaver.client.oauthApps.create({
      ...settings,
      // Unique across the owner's workspaces, and recognisable in Weaver.
      slug: `scrapbook-${row.provider}-${scope.workspaceId.slice(-8)}`.replace(/_/g, "-"),
    }),
  );
  config.oauth = linkOf(app);
  await scope.update(schema.connectors, connectorId, { config });
}

type FlowState = {
  workspaceId: string;
  connectorId: string;
  userId: string;
  label: string;
  nonce: string;
  exp: number;
};

/** Returns the link to send the browser to; Weaver takes it to the provider and back. */
export async function startOAuth(
  scope: WorkspaceScope,
  box: SecretBox,
  weaverConfig: Weaver | null | undefined,
  input: { connectorId: string; label: string; userId: string; appUrl: string },
): Promise<{ url: string }> {
  const weaver = requireWeaver(weaverConfig);
  const row = await scope.findById(schema.connectors, input.connectorId);
  if (!row || row.kind === "site") throw new NotFoundError("Connector not found");
  const oauth = oauthConfigOf(row);
  if (!oauth) throw new ConflictError("Set up this connector's OAuth client first");
  const state: FlowState = {
    workspaceId: scope.workspaceId,
    connectorId: row.id,
    userId: input.userId,
    label: input.label,
    nonce: randomBytes(16).toString("base64url"),
    exp: Date.now() + STATE_TTL_MS,
  };
  const started = await viaWeaver(() =>
    weaver.client.oauthApps.connect(oauth.weaverAppId, {
      label: input.label,
      returnTo: oauthReturnUri(input.appUrl, row.provider),
      state: box.seal(state),
    }),
  );
  return { url: started.url };
}

/**
 * Handles the browser's return from Weaver: checks the sealed state belongs to this user and
 * provider, then links the new connection as an account. `error` is Weaver's (or the
 * provider's) reason when the person didn't connect.
 */
export async function finishOAuth(
  db: Database,
  box: SecretBox,
  weaver: Weaver | null | undefined,
  input: {
    provider: string;
    state: string;
    connectionId: string | null;
    error: string | null;
    userId: string;
  },
): Promise<{ workspaceId: string; connectorId: string; accountId: string }> {
  let state: FlowState;
  try {
    state = box.open<FlowState>(input.state);
  } catch {
    throw new ValidationError("This sign-in link is invalid; start again");
  }
  if (state.exp < Date.now()) throw new ValidationError("This sign-in took too long; start again");
  if (state.userId !== input.userId) throw new ValidationError("Signed in as a different user");
  if (input.error) throw new ValidationError(`The account wasn't connected: ${input.error}`);
  if (!input.connectionId)
    throw new ValidationError("Scrape Weaver didn't say which account it connected");
  const scope = new WorkspaceScope(db, state.workspaceId);
  const row = await scope.findById(schema.connectors, state.connectorId);
  if (!row || row.provider !== input.provider) throw new NotFoundError("Connector not found");
  const account = await linkConnection(scope, box, weaver, {
    provider: row.provider,
    connectionId: input.connectionId,
    label: state.label,
  });
  return { workspaceId: state.workspaceId, connectorId: row.id, accountId: account.id };
}
