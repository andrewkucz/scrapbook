# 0038 — Websites, logins and OAuth accounts live in Scrape Weaver

Accepted. Its **config**, **OAuth apps** and **linking** parts are superseded by [0039](0039-weaver-connect-sessions.md): connect sessions on Weaver's pages and a scoped grant per workspace. Supersedes [0032](0032-local-bridge.md), [0033](0033-sites-sign-in-sessions.md), [0034](0034-ai-drafts-site-sign-ins.md) and [0035](0035-site-capabilities.md), the Arctic half of [0012](0012-tanstack-start-better-auth-arctic.md) and the OAuth part of [0017](0017-connectors-destinations-runs.md).

## Decision

- **Scrape Weaver** (the hosted service in the ScrapeLoom repo) owns everything about signing in on someone's behalf:
  - websites, their sign-in definitions, logins and sessions;
  - the bridge and site capabilities;
  - OAuth apps, the OAuth flow and its tokens.

  The hub keeps none of it. It calls Weaver's `/api/v1` through **`@scrapeloom/client`**, with each workspace's scoped grant ([0039](0039-weaver-connect-sessions.md)).

- **Config:** _superseded by [0039](0039-weaver-connect-sessions.md)._ Only `SCRAPE_WEAVER_URL` remains; each workspace pairs for its own token.
- **A linked website is a `site` connector.** Its `config` is `{weaverSiteId, slug, startUrl, domains, weaverUrl}`, a copy refreshed whenever the site is opened. Its `provider` key defaults to the Weaver slug.
  - Linking adds no tables. Unlinking deletes the connector and its accounts here; Weaver keeps the site and its logins. Unlinking is refused while a destination uses the site's actions or accounts.
  - The UI (**Websites**) lists linked sites with Weaver's live counts and shows each site's logins and active capabilities. Adding a site or a login, and signing in, are connect sessions ([0039](0039-weaver-connect-sessions.md)); capabilities are made in Weaver.
- **Weaver accounts.** An `accounts` row with `credential_type = 'weaver'` seals `{type: "weaver", connectionId, kind: "site" | "oauth"}`: a pointer to a Weaver connection, not a secret. A completed connect session links the connections the person shared ([0039](0039-weaver-connect-sessions.md)); linking one twice returns the same account. `AccountCredentialResolver` stays the only reader:
  - **oauth** → `{type: "oauth2", accessToken}`, from `connections.token(id)` on every use. Weaver refreshes the token; the hub never stores it.
  - **site** → `{type: "session", connectionId, domains, fetch}`. `fetch` is `connectionFetch` (Weaver's proxy), which adds the cookies there. `domains` come from the link, so a URL off the site is refused before Weaver is asked. Session state never reaches the hub. Copy as curl shows a `$SESSION_COOKIES` placeholder.
- **Capabilities are actions** `site:<provider>:<key>`, served by `WeaverSiteProvider` (an `ActionProvider`, [0009](0009-connector-contract.md)). Each run calls `capabilities.run(site, key, {connection, input})` with the account's connection.
  - The capability list is cached for 30 s per site.
  - Weaver's `retryable` flag decides whether a destination retries ([0017](0017-connectors-destinations-runs.md)).
  - `site` importers and `site` enrichers run read capabilities in the same way. Saving one checks that the capability exists and is `read`.
- **OAuth apps:** _superseded by [0039](0039-weaver-connect-sessions.md)._ Apps are made on Weaver's pages; the hub only suggests a new app's settings from the spec. What follows is history.
  - The app's endpoints and scopes default to the spec's `oauth2` scheme, and its API domains to the connector's base URL host.
  - `config.oauth` keeps `{weaverAppId, clientId, hasClientSecret, endpoints, scopes, redirectUri}`. The redirect URI to register with the provider is Weaver's callback.
  - **Connect:**
    1. `accounts.startOAuth` seals a state (workspace, connector, user, label, nonce, 10-minute expiry) and asks Weaver for a connect link, with `returnTo` set to `/api/connect/$provider/return`.
    2. Weaver runs the flow, stores the tokens and sends the browser back with `connection=<id>&state=…`.
    3. The hub checks its own state against the signed-in user, links the connection as an account and lands on the connector page.
  - The old Arctic callback route and the `accounts.refresh` job are gone.
- **Removed from the hub:**
  - `@scrapbook/sites` and `apps/bridge` (and its release workflow);
  - `/api/bridge/connect` and Settings › Bridge;
  - the site sign-in, session, run and capability tables (`bridge_tokens`, `site_*`);
  - the sign-in and capability AI drafts and `SITES_MODEL`;
  - Arctic and cheerio.
- **The migration** (`weaver_websites`) drops those tables. Since there are no users, it doesn't migrate data:
  - it deletes `site` connectors, which have no Weaver link;
  - it clears connectors' old `config.oauth`;
  - it marks `login` and `oauth2` accounts `retired`. Their blobs stay sealed, the resolver refuses them, and the UI says to connect again.
- **`@scrapeloom/client`** is pinned in the catalog, with `@scrapeloom/core` and `@scrapeloom/definitions` at the same version: 1.5.0 added it, and 2.0.0 added connect sessions ([0039](0039-weaver-connect-sessions.md)). While a client change settles, link `../scrapeloom/packages/client`, and pin the published version before deploying ([0015](0015-deployment-access-scrapeloom.md)).

## Why

- Signing in to websites and holding OAuth tokens is a product of its own: browsers, a bridge, sessions, drift, token refresh. Other apps want it too. Weaver offers it as an API to any site, so the hub keeps only what's particular to it: records, destinations, importers and lookups.
- The hub's rules still hold, and it gets simpler:
  - credentials still come only through `CredentialResolver`, and the sealed blob is now just a pointer;
  - passwords and sessions never reach the hub, so they can't leak from it;
  - AI isn't used outside the classifier any more.

## Revisit when

- Weaver's API needs a version the hub can't follow in step: put an adapter between `@scrapeloom/client` and `CredentialResolver`.
- One account should reach several workspaces: today each workspace links a connection separately.
