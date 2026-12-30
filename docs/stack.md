# Stack

The chosen technology per layer. Rows marked "not built" are tracked in the [roadmap](roadmap.md#not-built).

| Layer                | Choice                                                                                                                                   | Notes                                                                                                                 |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Monorepo             | **Vite+** (`vp`), pnpm workspaces + catalog                                                                                              | Expo runs via package scripts (Metro). See [0013](decisions/0013-monorepo-orpc-expo.md).                              |
| Web framework        | **TanStack Start** (React) + TanStack Query, Table, Form                                                                                 |                                                                                                                       |
| API                  | **oRPC**, contract-first, mounted in TanStack Start server routes                                                                        | `/api/rpc` for clients, `/api/v1` for REST + OpenAPI. No Hono.                                                        |
| Database             | **Postgres 18** (JSONB, `uuidv7()` ids); `pgvector`/PostGIS only when needed                                                             | Single datastore                                                                                                      |
| ORM / migrations     | **Drizzle**, for kernel tables only                                                                                                      | Domain data is JSONB                                                                                                  |
| Jobs / cron          | **pg-boss**, inside the web process                                                                                                      |                                                                                                                       |
| Validation           | **Ajv** (JSON Schema 2020-12)                                                                                                            | Schemas are generated from field kinds                                                                                |
| Expressions          | **JSONata**                                                                                                                              | Used for mappings, rule conditions and exporters (same as ScrapeLoom)                                                 |
| Identity             | **Better Auth** (+ API-key plugin, `tanstackStartCookies`, `@better-auth/expo`)                                                          | [0012](decisions/0012-tanstack-start-better-auth-arctic.md)                                                           |
| Connected accounts   | Workspace-scoped `accounts` table; OAuth and website logins through **Scrape Weaver** (`@scrapeloom/client`)                             | Separate from Better Auth; [0038](decisions/0038-scrape-weaver.md), [0039](decisions/0039-weaver-connect-sessions.md) |
| Secrets at rest      | Node `crypto` AES-GCM, master key in an env var                                                                                          |                                                                                                                       |
| Env config           | **varlock** (`.env.schema` per app, generated typed `ENV`)                                                                               | Validates at build and boot                                                                                           |
| Signals / scraping   | **ScrapeLoom**, `normalize-url`, ClearURLs rules                                                                                         |                                                                                                                       |
| Websites (no API)    | **Scrape Weaver** over its `/api/v1`, connect sessions polled; no browser automation in the hub                                          | [0038](decisions/0038-scrape-weaver.md), [0039](decisions/0039-weaver-connect-sessions.md)                            |
| LLM                  | **OpenRouter**: the classifier on `anthropic/claude-sonnet-5.5`                                                                          | [0010](decisions/0010-classification-first-class.md)                                                                  |
| Search               | Postgres full-text (`tsvector`); `pgvector` later                                                                                        | Queries only match titles so far                                                                                      |
| Connectors           | Our own `ActionProvider` contract; generic OpenAPI connector; native TS for GCal/Todoist (not built)                                     | [0009](decisions/0009-connector-contract.md)                                                                          |
| Long-tail automation | **n8n** sidecar via signed webhooks                                                                                                      | Signed webhooks work; the sidecar is not built                                                                        |
| Agent surface        | **MCP TypeScript SDK**                                                                                                                   | [0008](decisions/0008-agent-positioning-system-of-record.md)                                                          |
| Email intake         | `postal-mime`, from a relay webhook (e.g. Cloudflare Email Routing)                                                                      | [0028](decisions/0028-email-intake.md)                                                                                |
| Web UI               | **shadcn/ui**, Tailwind                                                                                                                  |                                                                                                                       |
| Web views            | Table: **TanStack Table** · Board: **dnd-kit** · Calendar: **FullCalendar v7** · Map: **MapLibre GL** (OpenFreeMap tiles) · Gallery: CSS | Each view kind is a thin wrapper bound to field kinds                                                                 |
| Map builder          | **`@xyflow/react`** (React Flow 13), lazy-loaded on `/map` only                                                                          | [0037](decisions/0037-map-builder.md)                                                                                 |
| Mobile               | **Expo**, iOS only; **`@expo/ui`** (SwiftUI) + **Uniwind**; **`expo-sharing`** to receive shares                                         | Doesn't mirror the web UI                                                                                             |
| Enrichment           | TMDB, OpenLibrary/Google Books, Google Places, IGDB                                                                                      | Bound to types via mappings                                                                                           |
| Files                | Disk volume or S3-compatible storage                                                                                                     | Workspace exports only, on a disk volume; uploads and S3 are not built                                                |
| Deploy               | **Dokploy** + Docker Compose on Andrew's OVHcloud VPS; env in the akvps repo + Infisical                                                 |                                                                                                                       |
| Backups              | `pg_dump` cron → S3-compatible storage                                                                                                   | Not built                                                                                                             |
| Errors               | Sentry (optional) + connector health page                                                                                                | Sentry is not built                                                                                                   |
| Tests                | **Vitest** via `vp test`; integration tests against a throwaway Postgres 18 the run starts (embedded-postgres)                           | No live external calls                                                                                                |

## Custom (the thin core)

1. Kernel schema and a data-access layer that scopes every query to a workspace
2. Field-kind registry: about 15 modules, each with a schema fragment, widgets, renderer, filters, index strategy and converters
3. Type editor and generated forms (our own renderer, web + native)
4. View composition (view kinds bound to fields)
5. Inbox, classifier cascade, triage UI, decision log
6. Routes, rules, destinations and mappings
7. The `ActionProvider` contract, the OpenAPI connector and a few native connectors
8. Generated projections: JSON Schema, OpenAPI, per-type SQL views, MCP tools

## Ruled out

- **NocoBase**, **Glide Data Grid**, Hono.
- Using any platform as the base (Directus, Baserow, Teable, NocoDB, Payload, PocketBase, Supabase). They own the model or UI, or they don't fit the license, Postgres or dynamic types.
- Teable, NocoDB, Datasette or Metabase are fine as optional read-mostly tools pointed at the generated SQL views.
