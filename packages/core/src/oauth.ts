/**
 * OAuth accounts (ADR 0012, 0038, 0039), through Scrape Weaver. OAuth apps and their client
 * secrets belong to the person's Weaver account and are managed on Weaver's pages only. Weaver
 * runs the authorization-code flow with PKCE, keeps the tokens and refreshes them. The hub
 * keeps, per account, only the Weaver connection id, and asks for a fresh access token on each
 * use.
 *
 * Connecting an account is a connect session (`accounts.connect`). The hub can suggest a new
 * app's settings, taken from the connector's spec, but never a secret: the person types the
 * client secret into Weaver.
 */
import { securitySchemesOf } from "@scrapbook/connectors";
import type { schema } from "@scrapbook/db";
import type { OAuthAppSuggestion } from "@scrapeloom/client";

type ConnectorRow = typeof schema.connectors.$inferSelect;

/** The spec's first authorization-code scheme. */
function specOAuth(row: ConnectorRow) {
  if (!row.spec) return null;
  for (const s of securitySchemesOf(row.spec)) {
    if (s.credential?.type === "oauth2" && s.credential.authorizationUrl) return s.credential;
  }
  return null;
}

/**
 * What Weaver prefills a new OAuth app with for this connector: the spec's endpoints and
 * scopes, and the connector's host (`connectorApiHost`) as the app's API domain. Null when the
 * spec has none.
 */
export function oauthSuggestionFor(
  row: ConnectorRow,
  apiDomain: string | null,
): OAuthAppSuggestion | null {
  const oauth = specOAuth(row);
  if (!oauth?.authorizationUrl || !oauth.tokenUrl) return null;
  return {
    name: row.name,
    authorizationUrl: oauth.authorizationUrl,
    tokenUrl: oauth.tokenUrl,
    scopes: oauth.scopes,
    // Most providers only return a refresh token when asked for offline access.
    authParams: { access_type: "offline", prompt: "consent" },
    ...(apiDomain ? { apiDomains: [apiDomain] } : {}),
  };
}
