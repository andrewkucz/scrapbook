# Roadmap

Each phase aims at the shortest path to daily use, not completeness.

## Phase 0 — Skeleton ✅

- Vite+ monorepo: `apps/web`, `apps/mobile`, `packages/*` ([0013](decisions/0013-monorepo-orpc-expo.md))
- Postgres + Drizzle kernel migrations; pg-boss running in the web process
- Better Auth (web + Expo) and API keys
- oRPC contract + handlers (RPC and OpenAPI)
- Deployment via Dokploy

## Phase 1 — Types lite ✅

- Workspaces + switcher ([0007](decisions/0007-workspaces.md))
- Field kinds, first set: text, longText, number, rating, date, url, select, multiSelect, status, relation, externalRef, image
- Type editor with copy-on-create traits
- Records: CRUD, generated forms, lenient Ajv validation, table view (web), list view (mobile)
- Generated per-type SQL views ([0016](decisions/0016-types-lite-implementation.md))
- **Done when** it works as a dynamic list keeper (movies, restaurants, books) on web and phone.

## Phase 2 — One destination ✅

- `ActionProvider` contract + generic OpenAPI connector ([0009](decisions/0009-connector-contract.md))
- Accounts: API keys first, then Arctic OAuth
- Recitree `importUrl`, triggered manually from a record or URL
- Destination config: action + account + JSONata mapping
- Job log and connector health ([0017](decisions/0017-connectors-destinations-runs.md))

## Phase 3 — Inbox, rules, classifier ✅

- Capture: web paste, iOS share (`expo-sharing`), API
- URL normalization; ScrapeLoom signals (oEmbed, JSON-LD, Open Graph)
- Rule editor (route/narrow outcomes, always auto-applied)
- LLM classification limited to the candidate routes; auto-apply at confidence ≥ 0.6 ([0010](decisions/0010-classification-first-class.md))
- Triage UI (web + mobile) and decision log
- Initial routes: Recipe, Restaurant, Media › {Book, TV show, Movie}
- As built: [0018](decisions/0018-inbox-rules-classifier.md)
- **Done when** a shared link lands in the right place, or sits in triage needing one tap.

## Later (unordered)

- Destinations: VB, Google Calendar, Todoist
- Enrichers bound to types (TMDB, OpenLibrary, Places)
- View kinds: board, calendar, map, gallery, ranked
- n8n sidecar
- Eval harness; rule suggestions from the decision log ("last 8 links from this host went to Recipe — make a rule?")
- Trait update diffs: review and apply trait changes per type
- Read-only MCP server, then proposal-only writes ([0008](decisions/0008-agent-positioning-system-of-record.md))
- Configurable importers (any CSV/export/API → field mapping, re-runnable)
- Email intake (purpose addresses like `bills@` and `save@`, where the address acts as a routing hint), digests, back-sync exporters (Goodreads CSV)
- Scheduled workspace export (JSON/CSV/Markdown)
- "Copy as curl" for any action (render the resolved request)
- Dashboard tiles defined as a query + template
- "Where have I seen this URL?" during triage
- Mirror and index integrated apps into the hub for unified search
- Local daemon for jobs that need home LAN or local files
- Far future: shareable **packs** (types, routes, rules, mappings, importers, ScrapeLoom definitions)
