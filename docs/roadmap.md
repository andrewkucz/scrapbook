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

## Phase 4 — Learning loop ✅

- Rule suggestions from the decision log ("the last 8 links from this host went to the same route — make a rule?"), dismissable
- "Seen before": where a URL already is (inbox, records, sends), across the owner's workspaces
- Classifier evals: replay past human decisions against a model and score accuracy, auto-apply precision and coverage
- As built: [0019](decisions/0019-learning-loop.md)
- **Done when** repeated triage choices turn into one-click rules, and a model change can be measured before it ships.

## Phase 5 — Outbound automation ✅

- Webhook connectors (POST JSON to a URL), optionally signed with an HMAC account
- Triggers: "a record of type T reaches condition C → send it to destination D", edge-triggered
- "Copy as curl" for any send (the resolved request, secrets as shell variables)
- Runs show where they came from (inbox route or trigger)
- As built: [0020](decisions/0020-outbound-automation.md)
- **Done when** a record changing state reaches another system without a click, and the exact request can be replayed by hand.

## Later (unordered)

- Destinations: VB, Google Calendar, Todoist
- Enrichers bound to types (TMDB, OpenLibrary, Places)
- View kinds: board, calendar, map, gallery, ranked
- n8n sidecar
- Trait update diffs: review and apply trait changes per type
- Read-only MCP server, then proposal-only writes ([0008](decisions/0008-agent-positioning-system-of-record.md))
- Configurable importers (any CSV/export/API → field mapping, re-runnable)
- Email intake (purpose addresses like `bills@` and `save@`, where the address acts as a routing hint), digests, back-sync exporters (Goodreads CSV)
- Scheduled workspace export (JSON/CSV/Markdown)
- Dashboard tiles defined as a query + template
- Mirror and index integrated apps into the hub for unified search
- Local daemon for jobs that need home LAN or local files
- Far future: shareable **packs** (types, routes, rules, mappings, importers, ScrapeLoom definitions)
