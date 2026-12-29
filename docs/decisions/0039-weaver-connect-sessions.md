# 0039 — Scrape Weaver connect sessions and per-workspace grants

Accepted. Supersedes the **config**, **OAuth apps** and **linking** parts of [0038](0038-scrape-weaver.md). The rest of 0038 still holds: what Weaver owns, `site` connectors, capabilities as actions, Weaver accounts as sealed pointers, and the proxy.

## Decision

- **Scrape Weaver is an external service.** Every step a person takes happens on Weaver's own pages: connecting an OAuth account, picking or adding a website and its logins, and signing in again. Weaver doesn't need to know the hub's URL: there are no redirects back and no return origins. The hub starts a **connect session**, sends the person to its `url` (with a short `code` to compare), and **long-polls** it (`connectSessions.get(id, {wait})`, up to 15 s a poll).
- **Config:** only `SCRAPE_WEAVER_URL`. `SCRAPE_WEAVER_TOKEN` is gone. Without the URL, `createWeaverServer` returns null and anything that needs Weaver fails with a `ConflictError` that names it. Pages read `me.weaver` and say so before anything is clicked: Workspace settings, Websites, a website's logins, and a connector's OAuth accounts (their Weaver buttons are disabled). Lists still load.
- **Pairing: one grant per workspace.** Workspace settings › Scrape Weaver › Connect calls `weaver.pair`.
  - It creates a session without a token (`client: {name: "scrapbook", detail: <workspace name>}`). Weaver shows the person who is asking, marked unverified, and the code.
  - Once the person allows it, the next poll carries a **scoped token** (`swk_`). Weaver sends it once. The hub seals it into the workspace's **grant**: an `accounts` row with `provider = 'scrape-weaver'` and `{type: "bearer", token}`. The grant's `label` is the Weaver user's email ("Connected as …").
  - `maxEffect` is left at Weaver's default, `write`, so a destructive capability needs a personal token in Weaver.
  - The grant is read only by `WeaverGrantResolver`, through `weaverFor(scope, server)`, which returns `{client, url, grantId}`. `AccountCredentialResolver`, `listAccounts`, `getAccount`, `updateAccount` and `deleteAccount` refuse or hide grant rows. `createAccount` reserves the provider. So no destination, importer or lookup can send the token anywhere.
  - Connector and site keys can't contain `-`, so `scrape-weaver` can't clash with one.
- **Grants are per connection.** A scoped token sees only the connections the person shared with it. Anything else answers 404, as do sites with no shared login. `connections.token()` is allowed. Capabilities are allowed up to `maxEffect`. Other endpoints (OAuth apps, scrapers, tokens) answer 403.
- **Connecting accounts:** `accounts.connect` returns `{sessionId, url, code, expiresAt}`, and nothing Weaver-internal. The input says what for:

  | Input                                  | Weaver `want`                                | Linked as                                                       |
  | -------------------------------------- | -------------------------------------------- | --------------------------------------------------------------- |
  | `{kind: "oauth", connectorId, label?}` | `{kind: "oauth", app?, label?, suggest}`     | accounts of that connector                                      |
  | `{kind: "site", siteId}`               | `{kind: "site", site: <weaver site id>}`     | accounts of that website                                        |
  | `{kind: "newSite", name?, startUrl?}`  | `{kind: "site", suggest?: {name, startUrl}}` | a new `site` connector from `connections[0].site` + `sites.get` |
  | `{kind: "repair", accountId}`          | `{kind: "repair", connection}`               | the same account                                                |
  - `app` is the Weaver app the connector's accounts belong to: `config.weaverAppId`, which the first linked account pins (and the migration keeps from 0038's `config.oauth`), else the app stored on its accounts' sealed pointers (`appId`), else asked of Weaver for accounts it still shares. `suggest` prefills a new app from the spec's `oauth2` scheme: endpoints, scopes, `access_type=offline` and the connector's API host as its API domain. It never includes a secret: the person types the client secret into Weaver.
  - `accounts.connectStatus` polls. When the session completes, it links the shared connections **in the session row's workspace**, inside a transaction that locks the row (`FOR UPDATE`). So two polls, or a poll and a cancel, link once. Linking is idempotent: a connection already linked returns its account. Each account takes its label from its connection (Weaver applies a requested `label` to a new account itself).
  - **Only what was asked for is linked.** Weaver's picker offers OAuth accounts of every app, so an OAuth connection is refused unless its `app` is the connector's (when known) and its `domains` (the app's API domains, each covering its subdomains) cover the connector's API host, where its token will be sent. A website session links website logins; a repair links the repaired connection. Everything else is **given back** (`grant.release`, unless another account here uses it) **before** the row settles: if Weaver can't be told, the poll fails and the next one tries again. The session lists what was skipped and why (`skipped: [{label, reason}]`), and the dialog shows it.
  - The UI is one **"Waiting for Scrape Weaver"** dialog. It opens `url` in a new tab (opened during the click, so it isn't blocked), shows the code and `waitingFor` (for example "bridge"), the settled states, and Cancel (`weaver.cancel`). Closing it (Esc, outside, ×) before it settles cancels the session and says so; a session that completed just before is linked instead. Polls are at least 2 s apart, and failed ones back off to 30 s.

- **Sessions in progress** are `weaver_sessions` rows (migration `weaver_connect_sessions`). Each has the workspace, user, purpose (`pair` | `connect`), Weaver's session id, the poll token (sealed, cleared once settled), the grant it was made with, its target (`{kind, connectorId | siteId | accountId}`), status, url, code, `waitingFor`, error, result (`{accountIds, siteId}` or `{user}`) and expiry.
  - Rows are read only through `WorkspaceScope`, so another workspace gets 404.
  - **A settled row is final.** Every write to an unsettled one checks `settled_at IS NULL`, so a slower poll can't undo what a faster one settled. Settled rows answer from the database without asking Weaver.
  - A session whose grant changed fails with "start again".
  - **Pairing without the token.** Weaver sends the scoped token once. If a poll sees "completed" without it, another poll may be saving it: the row stays `working` for 5 s, then fails with "Pair again".
  - **Nothing is left half done.** An unsettled row is polled whenever it's read, and the `weaver.sweep` cron job (every 5 minutes) polls rows nobody has asked about for a minute. A session completed in Weaver while nobody watched is linked or given back; the rest settle when Weaver expires them.
  - Settled rows older than a week are purged when new ones are made.
- **Giving connections back.** Deleting an account, or unlinking a website, calls `grant.release(connection)`, unless another account here still uses that connection. A 404 or 401 from Weaver is ignored. Other failures stop the delete, so nothing stays shared without anyone knowing.
- **Removed in Scrape Weaver.** If Weaver answers 404 for an account's connection (unshared or deleted there), the account is marked `credential_type = 'removed'` and shows "Removed in Scrape Weaver: connect it again". "Connect again" (a repair) starts the connector's OAuth or the website's site session. Sharing the same connection again revives the account, with its id, so destinations keep working.
- **Disconnected.** Any 401 from Weaver with the grant marks it `revoked`. Settings shows "disconnected", and everything that needs Weaver says to connect again. Pairing again replaces the grant.
  - `weaver.disconnect` revokes the grant in Weaver (`grant.revoke`), deletes it here and cancels sessions in progress. If Weaver can't be reached, it keeps the grant and says to retry or revoke it in Weaver.
  - Accounts and websites stay, unusable until the workspace is connected again.
  - There is no workspace delete yet. When one is added, it calls `disconnectWeaver` first.
- **API:**
  - `weaver.status` (`{configured, url, grant: {state, user, connectedAt, access}, session}`; `access` comes live from `me()`);
  - `weaver.pair`;
  - `weaver.cancel` (pair or connect sessions);
  - `weaver.disconnect`;
  - `me.weaver.connected`.
- **Removed:**
  - `SCRAPE_WEAVER_TOKEN`;
  - the OAuth app form, `connectors.setOAuth`, `connector.oauth` and `oauthRedirectUri`;
  - `accounts.link` and `accounts.startOAuth`;
  - `/api/connect/$provider/return`;
  - `sites.available`, `sites.link`, `sites.signIn` and the site picker.

  The migration clears `config.oauth` (keeping its `weaverAppId` as `config.weaverAppId`) and marks the old `weaver` accounts `removed`. They aren't deleted: destinations restrict the delete, and connecting again revives them.

- **The migration is one-way.** It drops `config.oauth` and turns `weaver` accounts into `removed`. Going back to 0038's code needs a forward fix (a migration that restores what that code expects), not a rollback.
- **Ops, once deployed:**
  - `SCRAPE_WEAVER_URL` is a plain value in the akvps repo (`services/andrewkucz/scrapbook.yaml`), not an Infisical secret. `SCRAPE_WEAVER_TOKEN` was never set there, so there's nothing to remove.
  - If Scrape Weaver still has an old full-access API token made for the hub (Settings › API tokens), revoke it. Nothing reads it any more, and it can reach the whole Weaver account.
  - Then pair each workspace (Workspace settings › Scrape Weaver) and connect its accounts again.

- **`@scrapeloom/client` 2.0** adds `connectSessions`, `grant` and `me().token.scope`. It's pinned in the catalog at 2.0.0, with `@scrapeloom/core` and `@scrapeloom/definitions`, each with a `minimumReleaseAgeExclude` entry ([0015](0015-deployment-access-scrapeloom.md)).

## Why

- 0038 coupled the two too closely. The hub held a full-access token for one Weaver user. Weaver had to trust the hub's return URLs. And OAuth app secrets went through the hub's forms. A device-style pairing gives each workspace its own grant, which the person can revoke in Weaver. That grant covers only what the person shared, so a leaked hub can't reach the rest of their Weaver account.
- Polling instead of redirects means Weaver needs no configuration for each client. The hub needs no public callback either, and the flow works the same from the web app, the API or another client.
- The hub's rules hold:
  - credentials and sessions stay sealed in Weaver;
  - the grant and poll tokens are sealed at rest and never sent to the browser or the model;
  - session rows are workspace-scoped;
  - everything goes through the one oRPC contract.

## Revisit when

- One person wants several workspaces to share a single grant.
- Weaver can push session changes (a webhook), and polling costs too much.
- The hub needs `destructive` capabilities: ask for `maxEffect` at pairing, and show it.
- A connector's base URL changes after its OAuth accounts are linked: the domain check runs when an account is linked, not on each use.
