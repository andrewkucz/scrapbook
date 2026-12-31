# Build brief

You are building **scrapbook**: a self-hosted, single-user (for now) data and integration hub. These docs are the spec. This file says how to work. The project root is the parent of `docs/`.

## Read first

1. [overview.md](overview.md): what the hub is, principles, external systems
2. [stack.md](stack.md): technology per layer, the custom core, what's ruled out
3. [roadmap.md](roadmap.md): the phases you'll build
4. [glossary.md](glossary.md): use these terms in code (the UI uses the plainer names in its second column)
5. The ADRs below, especially [0004](decisions/0004-storage-postgres-with-metadata-layer.md) (data model), [0009](decisions/0009-connector-contract.md) (connectors), [0010](decisions/0010-classification-first-class.md) (classifier) and [0013](decisions/0013-monorepo-orpc-expo.md) (repo layout)
6. [use-cases.md](use-cases.md): flows the design must eventually support

## How to work

- Build **one roadmap phase at a time**, starting with Phase 0.
- At the end of each phase:
  - meet the phase's done checks (below);
  - update the docs;
  - commit;
  - report what you built, anything you deviated from, and anything left open;
  - then **stop for review**. Don't start the next phase until told to.
- Initialize git in the project root if it isn't a repo yet. Commit at logical checkpoints within a phase.
- Prefer small, boring code that glues mature libraries together. Check current library docs rather than relying on memory; several choices (Vite+, TanStack Start, oRPC, `@expo/ui`, `expo-sharing`) are recent.

## Hard rules

- **No domain code.** Never write "movie", "restaurant", "book", "recipe" etc. into source code, schemas or migrations. Domains are data (types, routes, rules, mappings). Seed or example data is fine. Sofa, Beli and Goodreads are case studies only.
- **Deterministic core, bounded AI.** Core features work with AI off ([0002](decisions/0002-ai-is-optional.md)). The LLM is used in one place, the classifier's last step, where it outputs route labels only. Every call is tool-less and logged, and the model never sees credentials.
- **Credentials and sessions stay sealed.** Website passwords, sessions and OAuth tokens live in Scrape Weaver and never reach the hub; requests with a website login go through Weaver's proxy, only to the site's domains ([0038](decisions/0038-scrape-weaver.md)). Each workspace's scoped Weaver grant and session poll tokens are sealed too, and never reach the browser or the model ([0039](decisions/0039-weaver-connect-sessions.md)).
- **Workspace scoping everywhere.** Every kernel row has `workspace_id`. Every query goes through the data-access layer, which enforces it. No RLS.
- Drizzle is for **kernel tables only**. Record data is JSONB keyed by field key.
- **One API surface:** oRPC contract in `packages/contract`. The web app doesn't use TanStack Start server functions for data.
- Credentials come only from the `accounts` table via `CredentialResolver`, encrypted at rest. A Weaver account is a sealed pointer to a Scrape Weaver connection, resolved through Weaver on each use.
- Destinations never classify. Captures never fail or block.
- **Ruled out:** Hono, NocoBase, Glide Data Grid, Postgres RLS, one table per type, multi-typed records, any platform used as the base.
- Mobile is **iOS only**.
- Never commit secrets. Keep a `.env.example`.

## Stop and ask when

- You'd change or contradict an accepted ADR, or add a library outside [stack.md](stack.md) for a whole layer. Small utility libraries are fine.
- You need real credentials, API keys or production URLs.
- You'd change the VPS, Dokploy or production's env (the akvps repo), or touch anything else outside this repo. Deploying itself needs no ask: pushing to `main` deploys (see [AGENTS.md](../AGENTS.md)).
- You'd need a ScrapeLoom change you can't make in its repo (`../scrapeloom`, see [0015](decisions/0015-deployment-access-scrapeloom.md)).
- A requirement is ambiguous enough that a guess would be expensive to undo.

Otherwise make the call, then record it: a new ADR for anything structural, otherwise a line in the relevant doc.

## Environment

The web app reads every value when it starts (`@defaultDynamic=true` in `apps/web/.env.schema`); nothing is baked into the build. Production's env is set in the akvps repo (`../akvps`), not in Dokploy's UI: names and plain values in `services/andrewkucz/scrapbook.yaml`, secret values in Infisical. Merging an env change there redeploys the app; a changed secret applies on the next deploy. A new variable also needs a line in `docker-compose.yml`, which passes each one to the container by name.

| Var                                      | Purpose                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                           | Postgres (local via Docker Compose)                                                                                                                                                                                                                                                                                          |
| `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`  | Better Auth                                                                                                                                                                                                                                                                                                                  |
| `SIGNUP_ALLOWED_EMAILS`                  | Who may sign up: comma-separated emails or `*@domain` patterns; empty = nobody ([0015](decisions/0015-deployment-access-scrapeloom.md))                                                                                                                                                                                      |
| `SECRETS_MASTER_KEY`                     | AES-GCM key that encrypts `accounts` credentials                                                                                                                                                                                                                                                                             |
| `OPENROUTER_API_KEY`, `CLASSIFIER_MODEL` | LLM for the classifier (default `anthropic/claude-sonnet-5.5`). Without a key the classifier runs with AI off.                                                                                                                                                                                                               |
| `SCRAPE_WEAVER_URL`                      | Optional. Scrape Weaver's base URL: websites, their logins and OAuth accounts. Each workspace connects to it in Workspace settings, with no token in the env ([0039](decisions/0039-weaver-connect-sessions.md)). Without it those are off, and their pages say Weaver isn't set up. Production: `https://weaver.akucz.com`. |
| `EXPO_PUBLIC_API_URL`                    | Mobile app → API base URL                                                                                                                                                                                                                                                                                                    |
| `JOBS_ENABLED`                           | Optional, default `true`. `false` runs the web process without pg-boss workers or cron (send-only).                                                                                                                                                                                                                          |

API keys for Recitree, VB, Todoist etc. are **accounts stored in the app**, not env vars; website logins and OAuth accounts are connected on Scrape Weaver's pages. Local dev runs Postgres in Docker Compose (host port 5436); the iOS app runs in the Simulator. Tests need no running database: `vp test` starts a throwaway Postgres 18 (`packages/test-postgres`, embedded-postgres binaries, no Docker) with a freshly migrated `scrapbook_test`, and deletes it afterwards.

## Testing

- **Unit tests:**
  - field kinds: schema fragment, validation, converters;
  - rule evaluation (route vs narrow);
  - JSONata mappings;
  - URL normalization;
  - OpenAPI spec → actions.
- **Integration tests** against a real Postgres 18 that the test run starts and throws away (not mocks, not a server you have to run): the data-access layer, **workspace isolation**, lenient validation, generated SQL views, pg-boss jobs.
- **No live external calls in tests.** Use fixtures: a saved copy of Recitree's OpenAPI spec, ScrapeLoom signal fixtures, recorded OpenRouter responses.
- **End to end** (from Phase 3): capture → classify → triage → destination, with a mocked connector.

## Done checks per phase

Every phase also needs: `vp check` clean, tests passing, `docker compose up` working from a clean checkout, docs updated.

**Phase 0 — Skeleton**

- Monorepo layout as in [0013](decisions/0013-monorepo-orpc-expo.md). The web app and the Expo app both start via `vp run`.
- Kernel migrations apply to an empty database.
- Sign in works on web and in the iOS Simulator. An API key authenticates a curl call.
- One authenticated procedure works through `/api/rpc` (web and mobile client) and `/api/v1` (REST). The OpenAPI spec is served.
- A pg-boss job and a cron schedule run inside the web process.
- A Dockerfile + Compose file is ready for Dokploy. Pushing to `main` deploys it.

**Phase 1 — Types lite**

- Create and switch workspaces. Data never leaks between them (integration test).
- Create a type in the UI using every Phase 1 field kind, including a trait. Edit it later.
- Create and edit records through generated forms on web and mobile. An invalid record saves with `valid=false` and appears under "needs fixing".
- Table view (web) and list view (mobile).
- A per-type SQL view exists and can be queried with plain SQL.
- **Acceptance:** build a "Movies" list and a "Restaurants" list entirely through the UI, with no code changes.

**Phase 2 — One destination**

- Add a Recitree account (API key, encrypted). Load the Recitree OpenAPI spec and list its actions.
- Configure a destination (action + account + JSONata mapping). Sending a URL runs as a job, and the result links back.
- Failures retry, show up in the job log, and are visible on the connector health page.

**Phase 3 — Inbox, rules, classifier**

- Sharing a URL from iOS Safari/TikTok, pasting on the web, or POSTing to the API all create an inbox item immediately.
- Rules: route and narrow outcomes, editable in the UI, auto-applied.
- The LLM step only sees the remaining candidate routes, auto-applies at ≥ 0.6, and otherwise pre-selects a suggestion in triage. With AI off, ambiguous items go straight to triage.
- One tap in triage creates the record and/or calls the destination. Every decision is logged.
- **Acceptance:** with the initial routes configured (Recipe, Restaurant, Media › Book/TV show/Movie), a recipe TikTok ends up in Recitree, and an IMDb link ends up in triage as TV show vs Movie (or is auto-applied).

## Decisions

| ADR                                                            | Decision                                                                                                                                       |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [0002](decisions/0002-ai-is-optional.md)                       | AI is optional; deterministic core                                                                                                             |
| [0003](decisions/0003-own-the-core-integrate-the-leaves.md)    | Own the core and the data; integrate the leaves                                                                                                |
| [0004](decisions/0004-storage-postgres-with-metadata-layer.md) | Data model: typed kernel + field kinds in code, domain types as data (Postgres JSONB)                                                          |
| [0005](decisions/0005-mvp-url-inbox.md)                        | MVP core loop: URL inbox → classify → triage → route                                                                                           |
| [0006](decisions/0006-runtime-vps-postgres-pgboss.md)          | Runtime: Postgres + pg-boss, Docker Compose on a VPS via Dokploy                                                                               |
| [0007](decisions/0007-workspaces.md)                           | Workspaces are the top-level boundary                                                                                                          |
| [0008](decisions/0008-agent-positioning-system-of-record.md)   | The hub is a system of record that agents can use                                                                                              |
| [0009](decisions/0009-connector-contract.md)                   | Connectors implement our own `ActionProvider` contract                                                                                         |
| [0010](decisions/0010-classification-first-class.md)           | Classifier: rules → signals → LLM (route labels only)                                                                                          |
| [0011](decisions/0011-libraries-not-platforms.md)              | Libraries, not platforms                                                                                                                       |
| [0012](decisions/0012-tanstack-start-better-auth-arctic.md)    | TanStack Start; Better Auth for identity (Arctic half superseded by 0038)                                                                      |
| [0013](decisions/0013-monorepo-orpc-expo.md)                   | Monorepo: web + oRPC API, iOS Expo app, Vite+                                                                                                  |
| [0014](decisions/0014-request-context.md)                      | Request context: caller (session or API key) and workspace (`x-workspace-id`)                                                                  |
| [0015](decisions/0015-deployment-access-scrapeloom.md)         | Production URL, iOS bundle id, invite-only sign-up, ScrapeLoom via local link                                                                  |
| [0016](decisions/0016-types-lite-implementation.md)            | Types lite: field ids and keys, traits, links, type-change jobs, per-type SQL views                                                            |
| [0017](decisions/0017-connectors-destinations-runs.md)         | Connectors, accounts, destinations and the run log as built (OAuth superseded by 0038)                                                         |
| [0018](decisions/0018-inbox-rules-classifier.md)               | Inbox capture, normalization, signals, rules, the LLM step and triage as built                                                                 |
| [0019](decisions/0019-learning-loop.md)                        | Learning loop: rule suggestions, "seen before", classifier evals                                                                               |
| [0020](decisions/0020-outbound-automation.md)                  | Outbound automation: webhook connectors, triggers, copy as curl                                                                                |
| [0021](decisions/0021-view-kinds.md)                           | View kinds: saved views bound to fields by kind; geo and rank fields                                                                           |
| [0022](decisions/0022-agent-access-mcp.md)                     | Agent access: workspace tokens, read-only MCP server, proposals in triage                                                                      |
| [0023](decisions/0023-importers-exporters-workspace-export.md) | Importers (re-runnable CSV), exporters (back-sync CSVs), workspace exports                                                                     |
| [0024](decisions/0024-enrichers.md)                            | Enrichers: HTTP search/lookup or ScrapeLoom presets, reviewed changes                                                                          |
| [0025](decisions/0025-dashboard-tiles-and-trait-diffs.md)      | Dashboard tiles (query + template) and reviewed trait update diffs                                                                             |
| [0026](decisions/0026-workspace-restore.md)                    | Restore a workspace export as a new workspace (fresh ids, accounts left behind)                                                                |
| [0027](decisions/0027-auto-enrichment-on-capture.md)           | Auto enrichment on capture: `single` / `first` picks, empty fields only, never blocks                                                          |
| [0028](decisions/0028-email-intake.md)                         | Email intake via a relay webhook; `purpose[+workspace]@` is the routing hint                                                                   |
| [0029](decisions/0029-json-and-api-importers.md)               | JSON and API importer sources: rows by JSONata, account credentials, hourly/daily schedule                                                     |
| [0030](decisions/0030-type-library.md)                         | Type library: ready-made types as seed data, copied into a workspace with their views                                                          |
| [0031](decisions/0031-in-app-feedback.md)                      | In-app feedback: a floating button files GitHub issues with page and element context                                                           |
| [0032](decisions/0032-local-bridge.md)                         | _Superseded by 0038._ The bridge: a local Playwright browser that dials out to the hub                                                         |
| [0033](decisions/0033-sites-sign-in-sessions.md)               | _Superseded by 0038._ Sites: sign-in definitions, login accounts, sessions as a credential                                                     |
| [0034](decisions/0034-ai-drafts-site-sign-ins.md)              | _Superseded by 0038._ AI drafts site sign-ins                                                                                                  |
| [0035](decisions/0035-site-capabilities.md)                    | _Superseded by 0038._ Site capabilities as versioned, tested actions                                                                           |
| [0036](decisions/0036-navigation-and-in-app-help.md)           | Sidebar by data flow (11 sections with tabs), plain UI names, in-app help with real examples                                                   |
| [0037](decisions/0037-map-builder.md)                          | The map: draws existing references, edits via normal procedures; not a workflow engine                                                         |
| [0038](decisions/0038-scrape-weaver.md)                        | Websites, logins, sessions, the bridge and OAuth live in Scrape Weaver; the hub links them (config, OAuth apps and linking superseded by 0039) |
| [0039](decisions/0039-weaver-connect-sessions.md)              | Connect sessions on Weaver's pages, polled; one scoped grant per workspace, per connection                                                     |
| [0040](decisions/0040-more-field-kinds.md)                     | More field kinds: money, datetime, duration, file                                                                                              |
| [0041](decisions/0041-record-filters.md)                       | Record filters                                                                                                                                 |
| [0042](decisions/0042-field-indexes.md)                        | On-demand field indexes                                                                                                                        |
| [0043](decisions/0043-lists.md)                                | Lists: a type with one text field, edited as lines; display field; manual order                                                                |

## Docs conventions

- ADRs are short: **Decision**, **Why**, and **Revisit when** where useful. Specs live inline in the ADRs.
- What is and isn't built is tracked only in [roadmap.md](roadmap.md). "Accepted" on an ADR means decided, not built.
- Open questions go only in [open-questions.md](open-questions.md). Once one is answered, delete it there and record the answer in an ADR.
- Keep the docs succinct and current. They describe the system as it is meant to be, not its history.
