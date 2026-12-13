# scrapbook

A self-hosted data and integration hub: capture links from anywhere, classify and triage them, and keep them as records of user-defined types in switchable workspaces. The spec lives in [docs/](docs/index.md).

## Layout

```
apps/
  web/          TanStack Start: UI, oRPC API (/api/rpc, /api/v1), Better Auth, pg-boss workers
  mobile/       Expo (iOS only): capture, triage, lists
packages/
  contract/     oRPC contract shared by web, mobile and the OpenAPI spec
  core/         kernel logic: workspace-scoped data access, jobs, (later) types/records/classifier
  db/           Drizzle kernel schema + migrations
  fields/       field-kind registry
  connectors/   ActionProvider contract + connectors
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

## Sending to another app (destinations)

1. **Connectors → Add connector**: paste an OpenAPI spec URL (e.g. Recitree's `https://recitree.akucz.com/api/openapi.json`). Its actions are listed on the connector page.
2. On the connector page, **add an account**: pick the spec's API-key scheme and paste the key. Keys are encrypted with `SECRETS_MASTER_KEY` and never shown again. For OAuth APIs, set the connector's OAuth client, register `<app URL>/api/connect/<provider>/callback` with the provider, then use **Connect**.
3. **Destinations → New**: pick the action (e.g. `recipes.importUrl`) and the account, then write the JSONata mapping (e.g. `{"url": url}`). The preview shows the input for a sample record or URL. An optional result mapping turns the response into a link, e.g. `{"id": output.id, "url": "recitree://recipe/" & output.id}`.
4. Send from a record's **Send to…** menu or the destination's **Send a URL** form. Each send is a background job. Its run appears under **Runs** with its attempts and log, and retryable failures (network, 429, 5xx) are retried 3 times with backoff. The connector page shows health over the last 7 days.

To try this without external services, point a connector at scrapbook's own spec (`http://localhost:3001/api/v1/openapi.json`) with an API key from **Settings → API keys**.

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
