# 0033 — Sites: sign-in definitions, login accounts and sessions

Superseded by [0038](0038-scrape-weaver.md): sites, sign-ins, logins and sessions live in Scrape Weaver.

## Decision

- **A site is a website you sign in to:** a `connectors` row with `kind: "site"` and `config {startUrl, domains}`. Each domain covers its subdomains. Sites share the provider-key namespace with connectors, because accounts find their site by it, but they're listed under **Sites**, not Connectors.
- **A sign-in definition is data** (`@scrapbook/sites/definition`, `version: 1`):
  - `strategy`: `form` (the steps sign in) or `manual` (the person signs in; the steps only prepare the page);
  - `loginUrl`, and `credentialDomains` (default: the site's domains; add an identity provider here);
  - `steps`, at most 40, from a closed set: `goto`, `click` (optionally optional), `fill` (a `credential`: `username`, `password` or `totp`; or a literal `value`), `press`, `waitFor`, `handOver`. Targets are `{css}`, `{role, name}`, `{label}`, `{placeholder}` or `{text}`;
  - `success`: a page check that tells the sign-in worked (URL includes and excludes, selector, text pattern, cookie);
  - `check`: how a stored session is checked later, `http` (the hub fetches a page) or `browser` (the bridge opens it);
  - `headers`: extra request headers from session state, e.g. `Authorization: Bearer {{localStorage.token}}`. Also an `indexedDB` flag.
  - Validation also checks domains: the sign-in page and `goto` steps stay on the site's or credential domains, and the check stays on the site.
- **Definitions are versioned** in `site_auth_versions`: `draft` → `tested` → `active` → `retired`, with source `detected`, `ai`, `manual` or `import`.
  - Only a version a sign-in succeeded with can become active, unless forced. The first tested version becomes active by itself. At most one is active per site.
  - Definitions hold no secrets. They're exported with the workspace and can be pasted into another workspace's new site.
- **A login account** is an `accounts` row with credential type `login`: `username`, an optional `password` (without one, each sign-in waits for the person) and an optional TOTP secret (base32 or `otpauth://`). It's sealed like every credential.
  - Only the sign-in runner opens it (`openLoginCredential`). `AccountCredentialResolver` never returns it: for a login account it returns the account's session instead.
- **A session** is one row per login account in `site_sessions`: the sealed browser state (cookies, local storage, optionally IndexedDB) plus the user agent it was captured with. Its status is `authenticated`, `expired` or `error` (it never passed its check), with when it was signed in and checked, the last check error, and an expiry hint from the cookies.
- **The `session` credential** is how a session reaches HTTP pipelines.
  - It carries the site's domains, cookies, header templates and user agent. `applyCredential` sends only the cookies that match each request (RFC 6265 domain, path, secure and expiry rules).
  - It refuses any URL outside the site's domains (`credentialRefusal`).
  - So API importers, HTTP enrichers and OpenAPI or webhook destinations reach what's behind a sign-in with no change: pick the site account like any other. An account that isn't signed in, or whose session expired, fails loudly with "sign in again".
- **Runs** (`site_runs`) are pg-boss jobs (`sites.run`, no retries, 30-minute expiry). A run keeps a log, observations (value-free page outlines, detection, sign-in requests, the check), the latest screenshot and URL, and a waiting state that the UI answers with **I've signed in** or **Cancel**. A restart fails the runs that were in progress: their browser is gone.
  - **Inspect:**
    1. Opens the start page.
    2. Finds the sign-in form, or follows the way in to it.
    3. Notes CAPTCHAs and code prompts.
    4. Saves a detected draft. When there's no form, the draft is a manual sign-in.
    5. Asks the AI proposer for a second draft ([0034](0034-ai-drafts-site-sign-ins.md)).
  - **Sign in:**
    1. Opens a browser session with the account's previous state, so "remember this device" carries over.
    2. Goes to the sign-in page and stops early if the account is already signed in.
    3. Runs the steps. Credentials are typed only through `fillSecret`.
    4. Hands over to the person when a step fails, when the page shows a CAPTCHA or code prompt, or when the strategy is manual. It waits up to 10 minutes.
    5. "Signed in" means the success check holds on a page of the site itself, and the page asks for nothing more: no password field, code or CAPTCHA.
    6. Captures the state, runs the check, saves the session, and marks the version tested.
- **Checks have three outcomes:**
  - `authenticated`.
  - `expired`: a 401, a redirect off the site, or failed assertions.
  - `inconclusive`: a 403, 429, 5xx or network error. The session keeps its status, so bot walls and outages don't throw away a good session.
  - HTTP checks follow redirects only within the site, and keep cookies the site rotates.
  - Cron `sites.checkSessions` re-checks HTTP-mode sessions every 6 hours. **Check the session now** runs one on demand.
- **Hard limits:**
  - CAPTCHAs and other access controls are never solved or bypassed: the person handles them.
  - Credentials are submitted at most once per run, with no automatic retries, so a wrong password can't lock the account.
  - A password is opened only by the sign-in runner and travels only to the bridge, which types it. It never reaches logs, runs, the UI or a model. Session state leaves the database only sealed, or as cookies sent to the site itself.

## Changes from the original plan

The plan was written apart from scrapbook. Where it didn't fit:

- **Definitions belong to a workspace, not the whole app.** Every kernel row is workspace-scoped. Sharing is by JSON: export, then paste into a new site.
- **Sessions belong to accounts.** The plan said per user; here an account is the unit that has credentials, and a workspace can have several accounts per site.
- **No second credential store.** Login credentials are an account credential type, sealed like the rest. They're resolved on the hub and handed to the bridge one field at a time, through a command that checks the page's domain right before typing.
- **No retry loops.** The plan's "retry with backoff" would submit a password again and again: a lockout risk. A failed sign-in stops, and the next step is a person or an AI revision.
- **Sessions are a credential, not a separate API.** The plan had capabilities consume sessions. Here every existing HTTP pipeline can already use one, which is most of the value before capabilities exist.
- **Checks can be inconclusive,** and can run over HTTP from the hub instead of always opening a browser.
- **Added:** private and LAN hosts are blocked; earlier device state is restored at sign-in; TOTP codes are optional; interrupted runs are marked failed; credential domains are a separate list, so an identity provider can be allowed for typing but not for the session check.

## Why

- Most of what's useful behind a sign-in is reachable over plain HTTP once you hold the session. Making the session a credential gives importers, enrichers and destinations that reach immediately, through code that already handles credentials ([0017](0017-connectors-destinations-runs.md), [0029](0029-json-and-api-importers.md)).
- Definitions as data can be validated, diffed, versioned, exported and tested; they fail loudly, like connectors. Tested-before-active keeps a bad draft, from detection, AI or a person, away from accounts.

## Revisit when

- Sessions need refreshing without a person: a silent re-sign-in for accounts with a password, when no challenge appears.
- Sites need several browser sessions per account (e.g. per-role accounts).
