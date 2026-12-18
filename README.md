# scrapbook

A self-hosted data and integration hub: capture links from anywhere, classify and triage them, and keep them as records of user-defined types in switchable workspaces. The spec lives in [docs/](docs/index.md).

## Layout

```
apps/
  web/          TanStack Start: UI, oRPC API (/api/rpc, /api/v1), Better Auth, pg-boss workers
  mobile/       Expo (iOS only): capture, triage, lists and views
  bridge/       local Playwright browser the hub drives for site sign-ins (npm: scrapbridge)
packages/
  contract/     oRPC contract shared by web, mobile and the OpenAPI spec
  core/         kernel logic: workspace-scoped data access, jobs, types/records, views, destinations,
                inbox + classifier, triggers, agents, importers/exporters, enrichers
  db/           Drizzle kernel schema + migrations
  fields/       field-kind registry
  connectors/   ActionProvider contract + connectors
  signals/      URL normalization, short links, page signals (ScrapeLoom definitions)
  mcp/          MCP server for agents (/api/mcp)
  sites/        sign-in definitions, bridge protocol, detection, cookies, TOTP
  auth/         Better Auth config (sessions, API keys, Expo)
  ui/           shared shadcn/ui components
  test-postgres/ throwaway Postgres 18 for `vp test` (embedded-postgres; not in the web app's install)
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

The web process applies kernel migrations and starts pg-boss (workers + cron) on boot. Add your email to `SIGNUP_ALLOWED_EMAILS` in `apps/web/.env`, sign up at `/signup`, then create an API key under **API keys**:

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

### Email

Forward or send mail to an address on a domain that relays to `POST /api/v1/inbox/email` (for example, a Cloudflare Email Worker; there's a snippet in [ADR 0028](docs/decisions/0028-email-intake.md)). The address's local part is a purpose that rules can route on (`source.purpose = "bills"`). Add `+<workspace key>` to pick a workspace, as in `bills+home@…`. `save@` turns each link in the mail into its own inbox item. Other purposes keep the mail as one item with its text. You can limit senders per workspace.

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

## Views

A type's page shows its records as a table by default. **Add view** saves other ways to see them, each bound to fields by kind: a **board** (columns per status or select choice; drag cards between them), a **calendar** (a date field; drag to reschedule), a **gallery** (an image or URL field), a **map** (a location field), a **ranked** list (a rank field; drag to reorder) or a compact **list**. The iOS app shows the same saved views. Moving a card or rescheduling is an ordinary edit, so triggers fire on it.

## Agents (MCP)

**Workspace switcher → Agents** creates a token for the current workspace. Point any MCP client at `<app URL>/api/mcp` (streamable HTTP) with `Authorization: Bearer sbm_…`. Agents can `list_types`, `search_records` and `get_record`. With **Can propose**, they can also `propose_record` and `propose_action`, which land in the inbox as proposals. Nothing happens until you **Accept** (or **Edit & accept**) them. A token sees one workspace only, and workspaces hidden from search need an explicit opt-in.

```json
{
  "mcpServers": {
    "scrapbook": {
      "url": "https://scrapbook.akucz.com/api/mcp",
      "headers": { "Authorization": "Bearer sbm_…" }
    }
  }
}
```

## Import and export

- **Importers**: upload a CSV for a type. Scrapbook suggests a mapping from the headers (JSONata, e.g. ``{"rating": row.`My Rating`}``), converts text to each field's kind, and previews the first rows. With a **match field** (an id or URL column), importing the same export again updates changed rows instead of duplicating them. Imports don't fire triggers. Importers can also read **JSON** files or fetch an **API** (GET, with an account for the key), picking the rows with a JSONata expression such as `data.items`. API importers can re-run hourly or daily.
- **Exporters**: render a type as a file another app imports, such as the Goodreads or Letterboxd import CSV templates (adjust the field keys) or "All fields". Each row is a JSONata mapping over the record, with an optional filter.
- **Workspace export**: a zip of `workspace.json` (everything except credentials), one CSV per type, and one Markdown note per record (Obsidian-readable). Run one by hand or schedule it daily or weekly in workspace settings. Files go to `EXPORT_DIR`, a Docker volume in compose. **Restore** an export from Settings → Export: it always becomes a new workspace, and anything that used an account lists itself to reconnect.

## Sites and the bridge

A **site** is a website you sign in to, such as a store, a library or a utility account. Add it under **Sites** with its start page. Its data then reaches importers, enrichers and destinations through a signed-in session.

1. **Start the bridge** on your computer: create a token under **Settings › Bridge**, then run `npx scrapbridge@latest --hub https://your-hub` (it asks for the token and downloads Chromium the first time). After that, `npx scrapbridge@latest` whenever you need it. No checkout needed, just Node 22+. It dials out to the hub; nothing listens on your computer.
2. **Inspect** the site. The bridge opens it, finds the sign-in form, and saves drafts of a sign-in definition: one from detection, one from AI.
3. **Add an account** with a username and password (or none, to type it yourself), and an optional authenticator secret. Sign it in with a draft. You watch the window and take over for CAPTCHAs and codes. A draft that works becomes the one in use.
4. **Use the account** in an API importer, an HTTP enricher or a destination, like any account. Requests carry the session's cookies, only to the site's domains. Sessions are checked every few hours; an expired one shows on the site, and you sign it in again.

Passwords are only ever typed by the bridge into the site's own sign-in pages. AI drafts come from value-free page outlines: the model never sees credentials, cookies or screenshots.

## Enrichers

An enricher fills a record's fields from an outside source. It is configured, not coded: an HTTP search and lookup (presets for Open Library, TMDB and Google Places), or a ScrapeLoom definition run on the record's URL. On a record, **Enrich** searches, shows each proposed change next to the current value (only empty fields are ticked by default), and applies what you pick. The pick is stored in an external ref field, so **Refresh** can look it up again later. Keys for TMDB and Places live in accounts, like connector keys.

## Dashboard

The home page is made of tiles. A tile lists or counts records of one type that match a JSONata filter, for example `record.data.due <= today`, and can show one line per record from a template. An inbox tile shows what's waiting and how recent items were routed: by rule, by the model or by hand. `today` uses your device's time zone.

### Digests

A digest sends some dashboard tiles on a schedule (daily or weekly, at a local hour) through any destination, such as a webhook to a notification service or an action that creates a to-do. The destination's mapping gets `digest.text` (Markdown) and `digest.tiles` (JSON). Empty digests are skipped unless you send one by hand.

## Type library

**Types → Library** lists ready-made types: Restaurant, Book, Movie or show, and Bookmark. **Add** copies one into the workspace with its fields and views, and the copy is an ordinary type you can change. Their field keys match the enricher presets and the Goodreads and Letterboxd exports, so those need no mapping changes. To add a template, add an entry to `packages/core/src/seeds/type-templates.json`.

## Feedback

The button in the bottom-right corner of every signed-in page (or ⌘⇧. / Ctrl+Shift+.) files a note about the app as a GitHub issue labelled `in-app-feedback`. **Pick element** adds the element you click: its text, shadcn slots and React components, alongside the route. It needs `GITHUB_FEEDBACK_TOKEN`, a fine-grained token with Issues read/write on the repo. The repo is public, so issues never include who filed them. To work through them, ask an agent to "take feedback #12" or "do the oldest three": the `feedback` skill in `.claude/skills` finds the issues, fixes them and closes them with `Fixes #N`.

## Traits

Types copy a trait's fields when they're created, and editing a trait never changes a type on its own. When a trait has a newer version, its types show an update. You review the changes per type and apply the ones you want. Renames and kind changes migrate existing records. The same review lets you add a trait to an existing type.

## Commands

| Command                                | What it does                                                     |
| -------------------------------------- | ---------------------------------------------------------------- |
| `pnpm dev`                             | Web app + API (`vp dev` in apps/web)                             |
| `pnpm bridge`                          | Run the local bridge from source (`npx scrapbridge` elsewhere)   |
| `vp run bridge:release`                | Release the bridge: asks for the bump, tags, follows the run     |
| `pnpm dev:mobile` / `pnpm ios`         | Expo dev server / build and run in the iOS Simulator             |
| `pnpm check`                           | `vp check` (format, lint, types) + per-package `tsc`             |
| `vp test`                              | Unit + integration tests (they start their own Postgres)         |
| `pnpm db:generate` / `pnpm db:migrate` | Generate a migration from the Drizzle schema / apply migrations  |
| `pnpm auth:generate`                   | Regenerate Better Auth tables (then re-apply the `auth_` prefix) |
| `docker compose up -d --build`         | Full stack (web + Postgres), as deployed with Dokploy            |

Job handlers are registered when the dev server boots, so restart `pnpm dev` after changing a job's code.

Integration tests need no running database: `vp test` starts a throwaway Postgres 18 from the `embedded-postgres` binaries (no Docker), migrates a fresh `scrapbook_test` on it, and deletes it afterwards. To use a server of your own, set `TEST_DATABASE_URL` (the name must end in `_test`; it's dropped and recreated).

## Environment

Each app declares its environment in `.env.schema` ([varlock](https://varlock.dev)); `src/env.ts` is generated from it on install (`pnpm env:generate`). See [docs/index.md](docs/index.md#environment) for the variables. Secrets go in ignored `.env` files locally and in the Dokploy project environment in production.

## Deploy

`docker-compose.yml` is ready for Dokploy (web + Postgres). Production runs at `https://scrapbook.akucz.com`. Set `BETTER_AUTH_URL=https://scrapbook.akucz.com`, `BETTER_AUTH_SECRET`, `SECRETS_MASTER_KEY`, `SIGNUP_ALLOWED_EMAILS` and `POSTGRES_PASSWORD` in the environment; the defaults in the file are for local use only.

## License

MIT, see [LICENSE](LICENSE).
