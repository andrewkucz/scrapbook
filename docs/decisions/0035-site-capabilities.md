# 0035 — Site capabilities

Proposed (Part 2 of the website integration plan; Phase 17). Builds on [0032](0032-local-bridge.md), [0033](0033-sites-sign-in-sessions.md) and [0034](0034-ai-drafts-site-sign-ins.md).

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

## Build order

1. **17a: HTTP capabilities.** The model and versions, `http` execution with prelude and pagination, the `ActionProvider`, the importer source, manual JSON, fixtures. Done when a hand-written read capability on a signed-in site feeds a scheduled importer, and a write capability works as a destination.
2. **17b: Discovery.** Recording, detection and AI proposals. Done when doing a task once in the bridge's window yields a draft that passes its test.
3. **17c: Browser capabilities.** Protocol v2 (`select`, `extract`) and the enricher kind. Done when a site without an API can be read into records.
4. **17d: Drift.** Health, degraded state and AI repair.
5. **Later:** a headless bridge on the server; silent re-sign-in for accounts with a password when no challenge appears.

## Why

- Sessions already reach any API the owner points an importer at ([0033](0033-sites-sign-in-sessions.md)). Capabilities make that a first-class, named and tested operation, discoverable without reading network logs, and usable wherever actions are.
- `http` first: requests are fast, run on the server without the owner's computer, and can be tested from fixtures. Browser workflows are the fallback for sites without an API.

## Revisit when

- The open questions on capture bodies and server-side browsers ([open-questions.md](../open-questions.md)) are answered.
