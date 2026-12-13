# scrapbook

A self-hosted data and integration hub: capture links from anywhere, classify and triage them, and keep them as records of user-defined types in switchable workspaces. The spec lives in [docs/](docs/index.md).

## Layout

```
apps/
  web/          TanStack Start: UI, oRPC API (/api/rpc, /api/v1), Better Auth, pg-boss workers
  mobile/       Expo (iOS only): capture, triage, lists
packages/
  contract/     oRPC contract shared by web, mobile and the OpenAPI spec
  core/         kernel logic: workspace-scoped data access, jobs, types/records, destinations, inbox + classifier
  db/           Drizzle kernel schema + migrations
  fields/       field-kind registry
  connectors/   ActionProvider contract + connectors
  signals/      URL normalization, short links, page signals (ScrapeLoom definitions)
  auth/         Better Auth config (sessions, API keys, Expo)
  ui/           shared shadcn/ui components
  config/       shared tsconfig
```

## Getting started

Requires Node 26, pnpm 12 and Vite+ (`vp`), Docker, and Xcode for the iOS app.

```bash
pnpm install
cp apps/web/.env.example apps/web/.env        # fill in secrets (openssl rand -base64 32)
cp apps/mobile/.env.example apps/mobile/.env
pnpm db:start                                  # Postgres 18 on localhost:5436
pnpm dev                                       # web + API on http://localhost:3001
pnpm ios                                       # build and run the iOS app in the Simulator
```

The web process applies kernel migrations and starts pg-boss (workers + cron) on boot. Add your email to `SIGNUP_ALLOWED_EMAILS` in `apps/web/.env`, sign up at `/login`, then create an API key under **API keys**:

```bash
curl -H "x-api-key: sb_…" http://localhost:3001/api/v1/me
```

API reference: `/api/v1/docs`; OpenAPI spec: `/api/v1/openapi.json`. Send `x-workspace-id` to act in a specific workspace.

## The inbox

Anything you capture lands in **Inbox**: paste a link anywhere on the web inbox, share it to Scrapbook from any iOS app, or `POST /api/v1/inbox` (`{"url": "…"}` or `{"text": "…"}`). Capture is instant; a background job then resolves short links, strips tracking parameters, reads the page's signals (title, Open Graph, JSON-LD types, oEmbed captions) and classifies it:

1. **Routes** (`/routes`) are where things can go: a type to create a record of, a destination to send to, both, or neither (an untyped record). **Add starter routes** for an example set with host rules.
2. **Rules** (`/rules`) are JSONata conditions over `{url, host, path, query, text, source, signals}` that either pick a route or narrow the candidates. They always apply. Use the test panel to try one against a recent item.
3. If several routes remain and AI is on (workspace settings, plus `OPENROUTER_API_KEY` on the server), an LLM picks among them. Picks at or above the confidence threshold (0.6 by default) apply automatically; everything else waits in triage with the pick pre-selected.
4. **Triage** is one tap: a route, **Just save**, or **Dismiss**. **Remember for this host** turns the choice into a rule. Every decision is in `/decisions`.

Without an OpenRouter key everything still works: ambiguous items simply go to triage.

```bash
curl -H "x-api-key: sb_…" -H 'content-type: application/json' \
  -d '{"url": "https://vm.tiktok.com/…"}' http://localhost:3001/api/v1/inbox
```

**Learning.** `/rules` suggests a rule once a host's items keep going to the same route (3+ items, 80% agreement over 90 days). An item's page shows where its URL has been **seen before**. With an OpenRouter key, **Decisions → Evals** replays past human decisions against a model (`CLASSIFIER_MODEL` or one you name) and reports accuracy and how often auto-apply would have been right; each case is one paid LLM call.

## Sending to another app (destinations)

1. **Connectors → Add connector**: paste an OpenAPI spec URL (e.g. Recitree's `https://recitree.akucz.com/api/openapi.json`). Its actions are listed on the connector page.
2. On the connector page, **add an account**: pick the spec's API-key scheme and paste the key. Keys are encrypted with `SECRETS_MASTER_KEY` and never shown again. For OAuth APIs, set the connector's OAuth client, register `<app URL>/api/connect/<provider>/callback` with the provider, then use **Connect**.
3. **Destinations → New**: pick the action (e.g. `recipes.importUrl`) and the account, then write the JSONata mapping (e.g. `{"url": url}`). The preview shows the input for a sample record or URL. An optional result mapping turns the response into a link, e.g. `{"id": output.id, "url": "recitree://recipe/" & output.id}`.
4. Send from a record's **Send to…** menu or the destination's **Send a URL** form. Each send is a background job. Its run appears under **Runs** with its attempts and log, and retryable failures (network, 429, 5xx) are retried 3 times with backoff. The connector page shows health over the last 7 days.

To try this without external services, point a connector at scrapbook's own spec (`http://localhost:3001/api/v1/openapi.json`) with an API key from **Settings → API keys**.

### Webhooks and triggers

- A **webhook connector** has one action that POSTs the destination's mapping output as JSON to its URL, with an `x-scrapbook-delivery` header (the run id, for idempotency). Give it an **HMAC signing secret** account to sign requests: `x-scrapbook-timestamp: <unix seconds>` and `x-scrapbook-signature: sha256=<hex HMAC-SHA256(secret, "<timestamp>.<body>")>`. Verify by recomputing over the raw body and rejecting old timestamps.
- A **trigger** (`/triggers`) sends a record to a destination when a JSONata condition over `{record, previous, workspace}` becomes true: on create, or when an edit turns it from false to true (e.g. `record.data.status = "done"`). Edits that keep it true don't send again. Runs started by a trigger or an inbox route say so.
- **Copy as curl** on a destination or the **Send to…** menu renders the exact request a send would make, with secrets as shell variables (`$API_KEY`, `$TOKEN`, `$SIGNATURE`).

## Commands

| Command                                | What it does                                                     |
| -------------------------------------- | ---------------------------------------------------------------- |
| `pnpm dev`                             | Web app + API (`vp dev` in apps/web)                             |
| `pnpm dev:mobile` / `pnpm ios`         | Expo dev server / build and run in the iOS Simulator             |
| `pnpm check`                           | `vp check` (format, lint, types) + per-package `tsc`             |
| `vp test`                              | Unit + integration tests (needs `pnpm db:start`)                 |
| `pnpm db:generate` / `pnpm db:migrate` | Generate a migration from the Drizzle schema / apply migrations  |
| `pnpm auth:generate`                   | Regenerate Better Auth tables (then re-apply the `auth_` prefix) |
| `docker compose up -d --build`         | Full stack (web + Postgres), as deployed with Dokploy            |

Job handlers are registered when the dev server boots, so restart `pnpm dev` after changing a job's code.

Integration tests run against `scrapbook_test` on the Compose Postgres; it's dropped and re-migrated on every run. Override with `TEST_DATABASE_URL` (the name must end in `_test`).

## Environment

Each app declares its environment in `.env.schema` ([varlock](https://varlock.dev)); `src/env.ts` is generated from it on install (`pnpm env:generate`). See [docs/index.md](docs/index.md#environment) for the variables. Secrets go in ignored `.env` files locally and in the Dokploy project environment in production.

## Deploy

`docker-compose.yml` is ready for Dokploy (web + Postgres). Production runs at `https://scrapbook.akucz.com`. Set `BETTER_AUTH_URL=https://scrapbook.akucz.com`, `BETTER_AUTH_SECRET`, `SECRETS_MASTER_KEY`, `SIGNUP_ALLOWED_EMAILS` and `POSTGRES_PASSWORD` in the environment; the defaults in the file are for local use only.
