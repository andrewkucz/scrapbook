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
- Accounts: API keys first, then OAuth (now through Scrape Weaver, [0038](decisions/0038-scrape-weaver.md))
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

## Phase 6 — View kinds ✅

- Saved views per type, bound to fields by kind: table, list, gallery, board (status/select), calendar (date), map (geo), ranked (rank)
- New field kinds: `geo` (lat/lng/label, map links) and `rank` (manual order)
- Drag to move board cards, reschedule, and rerank; each is an ordinary record update that fires triggers
- Web: dnd-kit, FullCalendar, MapLibre with OpenFreeMap; iOS shows the same views natively
- As built: [0021](decisions/0021-view-kinds.md)
- **Done when** a type with a status, a date or a location gets a board, calendar or map without code.

## Phase 7 — Agents (MCP) ✅

- Workspace-bound agent tokens; hidden workspaces need explicit opt-in
- Read-only MCP server at `/api/mcp`: `list_types`, `search_records`, `get_record`
- Proposal-only writes: `propose_record`, `propose_action` land in triage; nothing runs until accepted
- As built: [0022](decisions/0022-agent-access-mcp.md)
- **Done when** an assistant can answer from the hub and suggest additions that wait for one tap.

## Phase 8 — Import and export ✅

- Re-runnable CSV importers (mapping suggested from headers, match field for updates, preview)
- Exporters as JSONata mappings, with Goodreads and Letterboxd import-CSV templates (back-sync)
- Whole-workspace export (JSON + CSV + Markdown zip), manual or scheduled daily/weekly
- As built: [0023](decisions/0023-importers-exporters-workspace-export.md)
- **Done when** another app's export comes in twice without duplicates, and the hub can produce another app's import file.

## Phase 9 — Enrichers ✅

- Enrichers as data: HTTP search/lookup or a ScrapeLoom definition, mapped to fields with JSONata
- Presets: Open Library (no key), TMDB, Google Places, page metadata
- Search → preview → apply per record, filling empty fields by default; refresh from the stored ref
- As built: [0024](decisions/0024-enrichers.md)
- **Done when** a record with only a title can be filled in from a source in a few taps, without code.

## Phase 10 — Dashboard and trait updates ✅

- Dashboard tiles as data: a type, a JSONata filter and sort, and a template (`records`, `count`), plus inbox health; `today` in the viewer's time zone
- Trait update diffs: see which types use an older trait version, review add / update / adopt / remove per type, apply through a normal type update
- As built: [0025](decisions/0025-dashboard-tiles-and-trait-diffs.md)
- **Done when** the home page answers "what's due, what's in progress, how is the inbox doing" without code, and a trait change reaches its types only after review.

## Phase 11 — Restore and auto-enrichment ✅

- Restore a workspace export (zip or `workspace.json`) as a new workspace: fresh ids, references rewritten, accounts listed to reconnect; exports now also carry traits, connectors, enrichers, tiles and external refs
- Enrichers can run on capture (`single` / `first`), filling empty fields in the background and noting the outcome on the record
- As built: [0026](decisions/0026-workspace-restore.md), [0027](decisions/0027-auto-enrichment-on-capture.md)
- **Done when** an export restores to a working copy in one step, and a captured link arrives already filled in when its source is unambiguous.

## Phase 12 — Email intake and digests ✅

- `POST /inbox/email` takes raw mail from a relay (Cloudflare Email Worker snippet in the ADR); `purpose[+workspace]@` sets `source.purpose` for rules and picks the workspace; `save@` splits links into items; sender allow-list; idempotent by Message-ID
- Digests: chosen tiles, rendered daily or weekly in a time zone, sent through any destination (`digest.text` is Markdown)
- As built: [0028](decisions/0028-email-intake.md)
- **Done when** forwarding a mail to `save@` puts its links in the inbox, a `bills@` mail can be routed by a rule, and a morning digest arrives through a webhook.

## Phase 13 — JSON and API importers ✅

- Importers read JSON files or fetch an API (GET, account credentials), picking rows with a JSONata expression; same mapping, match field, preview and run log as CSV
- API importers can run hourly or daily
- As built: [0029](decisions/0029-json-and-api-importers.md)
- **Done when** an app's JSON API can be synced into a type on a schedule without code, and re-runs update instead of duplicating.

## Phase 14 — Type library ✅

- Ready-made types (Restaurant, Book, Movie or show, Bookmark) as seed data; **Add** copies fields and views into the workspace
- As built: [0030](decisions/0030-type-library.md)
- **Done when** a new workspace gets a useful type, with views, in one click.

## Phase 15 — In-app feedback ✅

- A feedback button on every signed-in page files a GitHub issue (label `in-app-feedback`) with the route, and optionally a picked element's text, slots and React components
- `.claude/skills/feedback` lets an agent pick issues up, fix them and close them from the commit
- As built: [0031](decisions/0031-in-app-feedback.md)
- **Done when** a note written on a page becomes an issue an agent can act on without asking where it was.

## Phase 16 — Sites and the bridge ✅

_Moved to Scrape Weaver in Phase 18 ([0038](decisions/0038-scrape-weaver.md))._

- The bridge: a local Playwright browser that connects out to the hub over a WebSocket with a workspace token, and only runs a closed set of commands
- Sites: inspect (detection + an AI draft), versioned sign-in definitions, login accounts, sign-in runs that hand over to the person for CAPTCHAs and codes, sessions checked over HTTP every 6 hours
- Sessions are a credential: API importers, HTTP enrichers and destinations reach what's behind a sign-in
- As built: [0032](decisions/0032-local-bridge.md), [0033](decisions/0033-sites-sign-in-sessions.md), [0034](decisions/0034-ai-drafts-site-sign-ins.md)
- **Done when** a site can be added, inspected and signed in to with the person taking over only for challenges, and a scheduled API importer keeps reading data behind that sign-in.

## Phase 16b — Simpler navigation, in-app help, the map ✅

- Ten sidebar sections grouped by data flow, with tabs; plain UI names (categories, apps, websites, lookups, send log) over unchanged code names
- "About this page" help with a real worked example on every page, a `/help` guide, and a Getting started checklist on Home
- `/map`: the whole workspace on one canvas, with connections drawn and edited through the normal procedures
- As built: [0036](decisions/0036-navigation-and-in-app-help.md), [0037](decisions/0037-map-builder.md)

## Phase 17 — Site capabilities ✅

_Moved to Scrape Weaver in Phase 18 ([0038](decisions/0038-scrape-weaver.md))._

- Capabilities: versioned, tested operations on a site (HTTP requests with a prelude and pagination; browser workflows with `select` and `extract`), exposed as actions `site:<provider>:<key>`, the `site` importer source and the `site` lookup kind
- Discovery: record a task once in the bridge; detection drafts same-site JSON, GraphQL and form requests, and the AI proposer drafts too. Tests keep redacted fixtures that replay offline
- Drift: runs check their output; a capability that worked and stops is marked degraded with the failing shape, and Ask AI to fix drafts a repair
- As built: [0035](decisions/0035-site-capabilities.md) (built in one pass: HTTP, discovery, browser, drift)
- **Done when** doing a task once on a signed-in site yields a tested capability that an importer or destination uses on a schedule.

## Phase 18 — Websites and OAuth through Scrape Weaver ✅

- Sites, sign-ins, logins, sessions, the bridge, capabilities and OAuth tokens move to Scrape Weaver; the hub links sites and connections and calls `@scrapeloom/client`
- Weaver accounts: OAuth tokens fetched fresh on each use, website requests through Weaver's proxy, capabilities as `site:<provider>:<key>` actions, importers and lookups
- The hub's own site, bridge and OAuth code and tables are removed; Phases 16 and 17 live on in Weaver
- As built: [0038](decisions/0038-scrape-weaver.md)
- **Done when** a site linked from Weaver feeds a scheduled importer and a destination, and an OAuth account connected through Weaver sends with a fresh token, with no password, session or token stored in the hub.

## Phase 18b — Scrape Weaver as an external service

_Code is in; the done check below still needs confirming in production._

- Each workspace pairs with Weaver on Weaver's page and gets a scoped grant, covering only the connections the person shares; no `SCRAPE_WEAVER_TOKEN`, no return URLs
- Connecting OAuth accounts, adding websites and logins, and signing in again are connect sessions on Weaver's pages, long-polled by the hub; one "Waiting for Scrape Weaver" dialog
- Deleting an account or unlinking a website gives the connection back; Weaver's 404 shows "Removed in Scrape Weaver", a 401 disconnects the workspace
- As built: [0039](decisions/0039-weaver-connect-sessions.md)
- **Done when** a fresh workspace pairs, connects an OAuth account and a website login through Weaver's pages with nothing configured per client in Weaver, and deploys with `@scrapeloom/client` 2.0 pinned.

## Phase 19 — More field kinds, filters

- `money`: an amount in the field's currency
- `datetime`: a moment, stored in UTC and shown in your time zone; calendars show it at its time
- `duration`: a length of time, typed as `1h 30m`, `1:30` or a number
- `file`: an uploaded file, stored on a disk volume, in backups and restores
- Filters on `records.list`, REST and MCP, with operators per field kind
- "Index for filters" per field, for types with very many records
- Saved views have filters, and tables, lists and galleries have pages
- As built: [0040](decisions/0040-more-field-kinds.md), [0041](decisions/0041-record-filters.md), [0042](decisions/0042-field-indexes.md)

## Phase 20 — Lists

- Lists: lines of text made from just a name, edited in place on web and iOS, in your own order
- Add fields to a list at any time; it keeps working as a list, and gets a table and views
- Any type can be kept as a list, or have a list view; its display field is the line's text
- As built: [0043](decisions/0043-lists.md)

## Not built

The one list of documented things that don't exist yet, numbered for reference, not priority. When one is built, remove it here, keep the other numbers, and add a phase above.

**Search and workspaces**

8. Full-text record search (the `search` index exists; queries only match part of the title)
9. Global search across workspaces, respecting "Hidden from global search" ([0007](decisions/0007-workspaces.md))
10. Mirror and index integrated apps into the hub for unified search
11. PIN unlock for a workspace

**Connectors and destinations**

12. Native Google Calendar connector ([0009](decisions/0009-connector-contract.md))
13. Native Todoist connector
14. VB set up as a destination (try the OpenAPI connector first)
15. MCP connector: call actions on external MCP servers
16. n8n sidecar container

**Inputs**

17. `Source` runner: poll with a cursor, and receive signed webhooks, into the inbox (only the interface exists)
18. RSS and newsletter feeds → inbox (needs 17)
19. Todoist tasks tagged `@triage` → inbox, then completed there (needs 13 and 17)
20. Browser extension or bookmarklet → inbox
21. Message-to-self bot (Telegram or Discord) → inbox
22. Paged API importer sources ([0029](decisions/0029-json-and-api-importers.md))
23. AI extraction: unstructured text, e.g. a bill email, → a typed record draft ([0002](decisions/0002-ai-is-optional.md))

**Automation**

24. Triggers on a schedule or a time condition, e.g. "due tomorrow" ([0020](decisions/0020-outbound-automation.md))
25. Two-way Todoist sync, e.g. completing a task marks the bill paid (needs 13)

**Operations**

26. Scheduled `pg_dump` backups to S3-compatible storage, with a tested restore; uploaded files (`FILES_DIR`) need copying too, since a dump only has their rows
27. Off-site (S3) target for workspace exports
28. Sentry error reporting (optional)
29. Local daemon for jobs that need the home LAN or local files (Scrape Weaver's bridge is a start: [0038](decisions/0038-scrape-weaver.md))

**Far future**

30. Shareable **packs** (types, routes, rules, mappings, importers, ScrapeLoom definitions)
