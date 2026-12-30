# 0004 — Data model: typed kernel and field kinds in code, domain types as data

Accepted

## Decision

**Strong typing goes on the machinery; domains are data.** "Movie", "Restaurant" and "Book" never appear in source code.

**In code (TypeScript):**

- **Kernel:** Workspace, TypeDef, Record, Link, ExternalRef, InboxItem, Route, Rule, Destination, Account, View, DecisionLog. These are real columns managed by Drizzle.
- **Field-kind registry** (closed set): `text`, `longText`, `number`, `money`, `rating`, `date`, `datetime`, `duration`, `url`, `select`, `multiSelect`, `status` (ordered lifecycle), `relation`, `externalRef` (provider + id), `geo`, `image`/`file`, `rank`. Each kind is one module: JSON Schema fragment, validator, web and native widgets, renderer, filter/sort operators, index strategy, converters to and from other kinds.
- **View kinds:** table, list, gallery, board (select/status field), calendar (date field), map (geo field), ranked (rank field). They are generic over field kinds.
- **Capabilities:** enrichers, importers, exporters, connectors. Each declares its own schema and binds to user types through **JSONata mappings stored as config**.

**As data:** types and fields, traits, records, views, dashboards, routes, rules, mappings, enrichment bindings.

**Storage:**

```sql
type_defs     (id, workspace_id, key, name, icon, version, fields jsonb, settings jsonb)
              -- fields: [{key, name, kind, options, required, hidden, trait?: {id, version}}]
records       (id, workspace_id, type_id NULL,       -- NULL = untyped capture
               data jsonb,                           -- keyed by field key; unknown keys preserved
               title text, search tsvector,
               source jsonb, valid bool, issues jsonb,
               created_at, updated_at, deleted_at)
links         (id, workspace_id, from_id, to_id, field_key, position)  -- relations, backlinks, ordering/rank
external_refs (record_id, provider, external_id, url)                  -- dedupe, enrichment, import, sync
-- + inbox_items, routes, rules, destinations, accounts, views, decision_log, pg-boss tables
```

- **Our own field-list format is the source of truth.** JSON Schema (Ajv), forms, OpenAPI, MCP tools, LLM schemas and ScrapeLoom output schemas are generated from it.
- **Validation is lenient:** an invalid record still saves with `valid=false` + `issues` and shows up in a "needs fixing" view. Strict mode is opt-in per type.
- Relations live in `links`, never as ids inside JSONB.
- A **SQL view is generated per type** (e.g. `ws_personal.movie`) so external tools see real tables.
- There's a GIN index on `data`. Field kinds add expression indexes on demand (btree on `data->>'status'`, GiST for geo).
- **Forms:** our own renderer driven by the registry (not JSON Forms/RJSF).
- **Traits are copy-on-create with provenance.** Fields record `{trait, version}`. Editing a trait never silently changes existing types; the type editor offers a per-type diff to apply.
- **One type per record (or untyped).** Express overlap with relations, multiSelect tags or shared traits.
- Hub code handles records as `Record<FieldKey, FieldValue<Kind>>`, typed per field kind. Typed clients for external scripts can be generated from the JSON Schema.

**Schema evolution:** adding, hiding or renaming the display name of a field is metadata only. Renaming a key or changing a kind runs as a pg-boss job (kind changes go through the converter with a preview). Conversion failures are flagged, not dropped.

## Not built

Tracked in the [roadmap](../roadmap.md#not-built): the `money`, `datetime`, `duration` and `file` kinds, per-kind filter operators, and on-demand expression indexes (only the GIN index on `data` exists).

## Acceptance tests (config only, no domain code)

| Case                        | Needs                                                                                                                              |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Beli-like restaurants       | geo, externalRef(places), status, rating, rank, multiSelect; map + ranked views; Places enrichment                                 |
| Sofa-like lists             | status, dates, externalRef(tmdb), lists via relation + `links.position`; board + gallery views                                     |
| Goodreads-like books        | status as shelves, rating, dates, externalRef(isbn); a "Goodreads CSV" exporter mapping                                            |
| Bill tracker                | money, due date, status; calendar view; email source + extraction                                                                  |
| A type invented on the spot | Create it in the UI, add a route description, optionally a ScrapeLoom enricher. **If this needs a deploy, the design has failed.** |

When something needs code, add a field kind, view kind or capability — never a domain.

## Rejected

Per-type DDL tables (every field change becomes a migration); EAV; domain types in code; schemaless documents without a registry; MongoDB; multi-typing; live (non-copied) traits.

## Revisit when

JSONB performance hurts for one large type (promote it to a real table behind the same API), or lenient validation lets too much junk in.
