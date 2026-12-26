# 0035 — Site capabilities

Accepted, as built (Part 2 of the website integration plan; Phase 17). Builds on [0032](0032-local-bridge.md), [0033](0033-sites-sign-in-sessions.md) and [0034](0034-ai-drafts-site-sign-ins.md).

## Decision

- **A capability is one thing a site can do for you,** as data. It's versioned and tested like a sign-in definition, and independent of it: sign-in changes don't touch capabilities, and the reverse.
  - Its key is stable within the site (e.g. `orders.list`). It has a name, a description, an effect (`read`, `write` or `destructive`), and input and output as JSON Schema.
  - Its execution is one of two kinds:
    - `http`: a request template (method, URL and query with `{{input.x}}`, headers, a JSONata body over the input) and a response mapping (expected status, JSONata into the output). Optional extras: pagination (a JSONata expression that gives the next request) and a **prelude** that fetches a page first and extracts a value, such as a CSRF token, from HTML (selector), JSON (path), a cookie or a regex. The value can be used in templates.
    - `browser`: steps from the sign-in vocabulary plus `select`, `extract` and later `download`, then a JSONata mapping over what was extracted.
  - Fixtures: recorded input, a redacted response and the expected output.
  - Stored in `site_capability_versions` (site, key, version, status, definition, source, test run), with the same lifecycle as sign-in versions: draft → tested → active → retired. At most one active version per key.
- **The site connector is an `ActionProvider`** ([0009](0009-connector-contract.md)): active capabilities are actions `site:<provider>:<key>` with their input schema and effect. Everything built on actions works unchanged:
  - destinations and triggers;
  - the run log and connector health;
  - copy as curl for `http` capabilities, with session placeholders;
  - MCP, where `write` and `destructive` capabilities are only ever proposals in triage ([0022](0022-agent-access-mcp.md)).
  - Read capabilities also get two new uses: an **importer source** `site` (capability + input + paging, rows picked by JSONata, scheduled like API importers, [0029](0029-json-and-api-importers.md)) and an **enricher kind** `site` (search and lookup capabilities, [0024](0024-enrichers.md)).
- **Execution:**
  - `http` capabilities run on the hub with the account's `session` credential. Cookies the site rotates are written back to the session, and requests are paced per site (a minimum interval).
  - `browser` capabilities run through the bridge, with the session restored into an isolated browser session. This needs protocol v2: `select`, and `extract`, a fixed script that reads text and attributes by selector, repeated over a container. Later, the same bridge can run headless on the server with its own token, for capabilities that never need a person.
  - An expired session fails the run with "sign in again" and marks the session expired.
- **Discovery:**
  1. **Recording:** a `record` run opens the site, signed in, in the bridge. The person does the task once, and the bridge captures what happens:
     - requests and responses (fetch, XHR, documents and form posts), with bodies;
     - the person's clicks and fills, as targets.
       Before anything leaves the bridge: typed secrets and cookie values are scrubbed; credential and session headers are dropped; JSON keys that look like secrets (`token`, `secret`, `password`, `session`, `auth`) are masked.
  2. **Detection** finds candidates in the capture: same-site JSON endpoints, GraphQL operations, form posts.
  3. **The AI proposer** turns a capture into drafts, preferring `http` and falling back to a `browser` workflow. The limits of [0034](0034-ai-drafts-site-sign-ins.md) apply: one tool-less call, a strict schema, drafts only, domain-bounded. The model sees bodies as shapes with a few shortened sample values.
  4. Manual: write a capability, or paste one from another workspace.
- **Testing before use:**
  - A `read` capability is tested by running it live with a chosen account. The output must match its schema, and the redacted response becomes a fixture that `vp test` can replay offline.
  - A `write` or `destructive` capability is only ever tested when the person confirms that run, with input they choose; never automatically.
  - Only tested versions become active, unless forced.
- **Drift:** every run validates its output against the schema. Mismatches, and status codes that used to work, mark the capability degraded on the site's health, keep the failing response's shape, and offer **Ask AI to fix** (like a failed sign-in).
- **Limits:**
  - Requests stay on the site's domains with that site's session.
  - No code from definitions runs anywhere; browser workflows use the closed step set.
  - No CAPTCHA solving.
  - Writes happen only where the owner wired them up (a destination or trigger) or approved them (triage).

## As built

- **Where it lives:**
  - The definition schema, templates and effect rules are in `@scrapbook/sites/capability`; capture redaction, shapes and detection in `@scrapbook/sites/capture`.
  - `http` execution and fixture replay are in `@scrapbook/connectors/site-capability`; versions, the provider, tests and drift in `@scrapbook/core` (`site-capabilities.ts`); the proposer in `capability-proposer.ts`.
- **Definitions:**
  - URLs start with a literal origin on the site's domains; templates fill only the path, query, headers and fill values, URL-encoded.
  - A `DELETE` must be `destructive`, a `GET` has no body, and a browser workflow needs an `extract` step.
  - Fixtures live in the definition, at most 5; a test keeps the newest 3. Saving refuses a definition whose fixtures no longer replay.
  - The owner may call a `POST` a read (sites search with POST). AI drafts are raised to the effect their request implies: GET and GraphQL queries read, DELETE is destructive, other methods write.
- **Running:**
  - Requests follow redirects themselves and never leave the domains; leaving them is a session failure.
  - A 401 marks the session expired. 408, 429 and 5xx are retryable.
  - Requests are paced to one a second per site, in process.
  - Rotated cookies are re-sealed into the session from importers, enrichers, destinations and tests alike: the `session` credential carries the hooks.
- **Bridge protocol 2:**
  - Adds `select`, `extract`, `record` and `capture`; the hello carries `protocol`.
  - v1 bridges keep working for sign-ins. v2 commands sent to them fail with "restart it with npx scrapbridge@latest".
  - `extract` resolves links to absolute URLs and never reads field values.
- **Recording:**
  - The bridge keeps same-site fetch, XHR and document exchanges (text bodies up to 64 KB, at most 300), and clicks, changes and Enter as targets. Password, one-time-code and hidden values are masked.
  - The hub redacts again with every cookie value of the session, and keeps the last 150 exchanges with bodies cut to 20 KB.
  - Detection drafts up to 8 candidates, reads first. Recorded query and body values become input defaults, and id-like path segments become inputs.
- **The AI:**
  - Answers the open question on capture bodies: the model sees shapes plus at most 2 sample values per field, each shortened to 24 characters. Keys that look like secrets never show a value.
  - It drafts at most 3 capabilities from a recording and 1 repair. A repair keeps the key and sees the failing shape, the shape when it worked, and the last test's log.
- **Tests:**
  - A test is a site run of kind `test`.
  - Answers the open question on writes: a write is tested only by a run the owner confirms, with input they choose. There's no dry run.
  - A passing test marks the version tested and activates it when its key has no active version.
- **Drift:**
  - A version is marked degraded only if it worked before (`lastOkAt` or a passing test).
  - Drift is a bad output, a failed prelude or step, or a status other than 401, 403, 408, 429 and 5xx: sign-ins, bot walls, rate limits and outages aren't drift.
  - The next run that works clears it.
- **Not built:**
  - `download` steps.
  - The headless bridge on the server (the open question stays answered as "later": browser capabilities need the owner's bridge).
  - Silent re-sign-in.
  - MCP tools that run read capabilities directly: agents reach capabilities only through destinations, as proposals.

## Why

- Sessions already reach any API the owner points an importer at ([0033](0033-sites-sign-in-sessions.md)). Capabilities make that a first-class, named and tested operation, discoverable without reading network logs, and usable wherever actions are.
- `http` first: requests are fast, run on the server without the owner's computer, and can be tested from fixtures. Browser workflows are the fallback for sites without an API.

## Revisit when

- Browser capabilities need to run without the owner's computer (a headless bridge on the server).
- A site offers a sandbox or dry run worth using for write tests.
- Agents need to run read capabilities directly, not only through destinations.
