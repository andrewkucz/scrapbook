/**
 * OAuth accounts (ADR 0012) with Arctic's generic OAuth2 client (authorization code + PKCE).
 *
 * - The OAuth app (client id + encrypted secret, endpoints, scopes) is configured on the
 *   connector; endpoints default to the spec's `oauth2` security scheme.
 * - The flow's state (workspace, connector, user, PKCE verifier, expiry) travels sealed in
 *   the `state` parameter, so no server-side session or cookie is needed and it can't be
 *   forged or read on the way.
 * - Tokens are stored as an `oauth2` account. They're refreshed when used (if about to
 *   expire) and by the `accounts.refresh` cron job.
 */
import { schema } from "@scrapbook/db";
import type { Database } from "@scrapbook/db";
import {
  CodeChallengeMethod,
  OAuth2Client,
  type OAuth2Tokens,
  generateCodeVerifier,
  generateState,
} from "arctic";
import { and, eq, isNotNull, lt } from "drizzle-orm";

import type { StoredCredential } from "./accounts";
import { securitySchemesOf } from "@scrapbook/connectors";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { defineJob } from "./jobs";
import { WorkspaceScope } from "./scope";
import type { SecretBox } from "./secrets";

type ConnectorRow = typeof schema.connectors.$inferSelect;
type AccountRow = typeof schema.accounts.$inferSelect;

export type OAuthClientConfig = {
  clientId: string;
  /** Sealed with the SecretBox; null for public clients. */
  clientSecret: string | null;
  authorizationUrl: string;
  tokenUrl: string;
  scopes: string[];
};

const STATE_TTL_MS = 10 * 60 * 1000;
/** Refresh when a token has less than this left. */
const REFRESH_MARGIN_MS = 2 * 60 * 1000;

export function oauthRedirectUri(appUrl: string, provider: string): string {
  return `${appUrl.replace(/\/$/, "")}/api/connect/${encodeURIComponent(provider)}/callback`;
}

export function oauthConfigOf(row: ConnectorRow): OAuthClientConfig | null {
  const oauth = (row.config as { oauth?: OAuthClientConfig }).oauth;
  return oauth?.clientId ? oauth : null;
}

/** The spec's first authorization-code scheme, used as defaults. */
function specOAuth(row: ConnectorRow) {
  if (!row.spec) return null;
  for (const s of securitySchemesOf(row.spec)) {
    if (s.credential?.type === "oauth2" && s.credential.authorizationUrl) return s.credential;
  }
  return null;
}

export async function setConnectorOAuth(
  scope: WorkspaceScope,
  box: SecretBox,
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
  if (!row) throw new NotFoundError("Connector not found");
  const config = { ...(row.config as Record<string, unknown>) };
  if (!input) {
    delete config.oauth;
  } else {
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
    const oauth: OAuthClientConfig = {
      clientId: input.clientId,
      clientSecret:
        input.clientSecret === undefined
          ? (current?.clientSecret ?? null)
          : input.clientSecret
            ? box.seal(input.clientSecret)
            : null,
      authorizationUrl,
      tokenUrl,
      scopes: input.scopes ?? current?.scopes ?? fromSpec?.scopes ?? [],
    };
    config.oauth = oauth;
  }
  await scope.update(schema.connectors, connectorId, { config });
}

function clientFor(box: SecretBox, oauth: OAuthClientConfig, redirectUri: string | null) {
  const secret = oauth.clientSecret ? box.open<string>(oauth.clientSecret) : null;
  return new OAuth2Client(oauth.clientId, secret, redirectUri);
}

type FlowState = {
  workspaceId: string;
  connectorId: string;
  userId: string;
  label: string;
  verifier: string;
  nonce: string;
  exp: number;
};

/** Returns the authorization URL to send the user to. */
export async function startOAuth(
  scope: WorkspaceScope,
  box: SecretBox,
  input: { connectorId: string; label: string; userId: string; appUrl: string },
): Promise<{ url: string }> {
  const row = await scope.findById(schema.connectors, input.connectorId);
  if (!row) throw new NotFoundError("Connector not found");
  const oauth = oauthConfigOf(row);
  if (!oauth) throw new ConflictError("Set up this connector's OAuth client first");
  const verifier = generateCodeVerifier();
  const state: FlowState = {
    workspaceId: scope.workspaceId,
    connectorId: row.id,
    userId: input.userId,
    label: input.label,
    verifier,
    nonce: generateState(),
    exp: Date.now() + STATE_TTL_MS,
  };
  const client = clientFor(box, oauth, oauthRedirectUri(input.appUrl, row.provider));
  const url = client.createAuthorizationURLWithPKCE(
    oauth.authorizationUrl,
    box.seal(state),
    CodeChallengeMethod.S256,
    verifier,
    oauth.scopes,
  );
  // Most providers only return a refresh token when asked for offline access.
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  return { url: url.toString() };
}

function tokensToCredential(
  tokens: OAuth2Tokens,
  tokenUrl: string,
  fallback: { refreshToken?: string; scopes: string[] },
): StoredCredential & { type: "oauth2" } {
  let expiresAt: number | undefined;
  try {
    expiresAt = tokens.accessTokenExpiresAt().getTime();
  } catch {
    expiresAt = undefined;
  }
  return {
    type: "oauth2",
    accessToken: tokens.accessToken(),
    expiresAt,
    scopes: tokens.hasScopes() ? tokens.scopes() : fallback.scopes,
    refreshToken: tokens.hasRefreshToken() ? tokens.refreshToken() : fallback.refreshToken,
    tokenUrl,
  };
}

/**
 * Handles the provider's redirect: checks the sealed state belongs to this user and
 * provider, exchanges the code, and stores the tokens as a new account.
 */
export async function finishOAuth(
  db: Database,
  box: SecretBox,
  input: { provider: string; state: string; code: string; userId: string; appUrl: string },
): Promise<{ workspaceId: string; connectorId: string; accountId: string }> {
  let state: FlowState;
  try {
    state = box.open<FlowState>(input.state);
  } catch {
    throw new ValidationError("This sign-in link is invalid; start again");
  }
  if (state.exp < Date.now()) throw new ValidationError("This sign-in took too long; start again");
  if (state.userId !== input.userId) throw new ValidationError("Signed in as a different user");
  const scope = new WorkspaceScope(db, state.workspaceId);
  const row = await scope.findById(schema.connectors, state.connectorId);
  if (!row || row.provider !== input.provider) throw new NotFoundError("Connector not found");
  const oauth = oauthConfigOf(row);
  if (!oauth) throw new ConflictError("The connector's OAuth client was removed");

  const client = clientFor(box, oauth, oauthRedirectUri(input.appUrl, row.provider));
  const tokens = await client.validateAuthorizationCode(oauth.tokenUrl, input.code, state.verifier);
  const credential = tokensToCredential(tokens, oauth.tokenUrl, { scopes: oauth.scopes });
  const account = await scope.insert(schema.accounts, {
    provider: row.provider,
    label: state.label,
    credentialType: "oauth2",
    credentials: box.seal(credential),
    scopes: credential.scopes,
    expiresAt: credential.expiresAt ? new Date(credential.expiresAt) : null,
  });
  return { workspaceId: state.workspaceId, connectorId: row.id, accountId: account.id };
}

async function refreshAccount(
  scope: WorkspaceScope,
  box: SecretBox,
  row: AccountRow,
  credential: StoredCredential & { type: "oauth2" },
): Promise<StoredCredential> {
  if (!credential.refreshToken) return credential;
  const [connector] = await scope.findMany(schema.connectors, {
    where: eq(schema.connectors.provider, row.provider),
  });
  const oauth = connector ? oauthConfigOf(connector) : null;
  if (!oauth) return credential;
  const tokenUrl = credential.tokenUrl ?? oauth.tokenUrl;
  const tokens = await clientFor(box, oauth, null).refreshAccessToken(
    tokenUrl,
    credential.refreshToken,
    [],
  );
  const next = tokensToCredential(tokens, tokenUrl, {
    refreshToken: credential.refreshToken,
    scopes: credential.scopes,
  });
  await scope.update(schema.accounts, row.id, {
    credentials: box.seal(next),
    scopes: next.scopes,
    expiresAt: next.expiresAt ? new Date(next.expiresAt) : null,
  });
  return next;
}

/** For `AccountCredentialResolver`: refreshes an OAuth token that's about to expire. */
export function oauthRefresher(scope: WorkspaceScope, box: SecretBox) {
  return async (row: AccountRow, credential: StoredCredential): Promise<StoredCredential> => {
    if (credential.type !== "oauth2") return credential;
    const expiring = credential.expiresAt && credential.expiresAt - Date.now() < REFRESH_MARGIN_MS;
    return expiring ? refreshAccount(scope, box, row, credential) : credential;
  };
}

export const ACCOUNT_REFRESH_JOB = "accounts.refresh";

/** Every 10 minutes: refresh OAuth tokens expiring within the next 15. */
export function accountRefreshJob(db: Database, box: SecretBox) {
  return defineJob<{ workspaceId?: string }, { refreshed: number; failed: number }>({
    name: ACCOUNT_REFRESH_JOB,
    cron: "*/10 * * * *",
    retryLimit: 0,
    handler: async () => {
      const soon = new Date(Date.now() + 15 * 60 * 1000);
      // System job: reads across workspaces, then works through each account's own scope.
      const rows = await db
        .select()
        .from(schema.accounts)
        .where(
          and(
            eq(schema.accounts.credentialType, "oauth2"),
            isNotNull(schema.accounts.expiresAt),
            lt(schema.accounts.expiresAt, soon),
          ),
        );
      let refreshed = 0;
      let failed = 0;
      for (const row of rows) {
        const scope = new WorkspaceScope(db, row.workspaceId);
        try {
          const credential = box.open<StoredCredential>(row.credentials);
          if (credential.type !== "oauth2" || !credential.refreshToken) continue;
          await refreshAccount(scope, box, row, credential);
          refreshed++;
        } catch (e) {
          failed++;
          console.error(`[accounts.refresh] ${row.provider}/${row.label}:`, e);
        }
      }
      return { refreshed, failed };
    },
  });
}
