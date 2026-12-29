# Overview

A self-hosted hub for one person. Things come in: pasted or shared URLs first, and later email, feeds and APIs. The hub classifies and triages them, then stores them as **records** of **user-declared types** inside switchable **workspaces**. Data goes back out as views and dashboards, a personal API, and pushes to other apps (**destinations**).

```
INPUTS                      CORE (per workspace)                 OUTPUTS
URL inbox (web, iOS share)  types + records                      views / dashboard
email, feeds, APIs (later)  inbox → classifier → triage          personal REST API (+ MCP later)
ScrapeLoom definitions      routes, rules, destinations          destinations (Recitree, VB, GCal, Todoist)
forms (generated)           accounts (N per provider), jobs      exports / back-sync
```

## Principles

- **Dynamic.** Domain types (movie, restaurant, book…) are data, never code. If a new type needs a deploy, the design has failed ([0004](decisions/0004-storage-postgres-with-metadata-layer.md)).
- **Deterministic first.** The core works with AI off. AI only classifies, outputting route labels ([0002](decisions/0002-ai-is-optional.md), [0010](decisions/0010-classification-first-class.md)).
- **Own the data.** The hub is the source of truth. An external service gets at most a back-sync, and only where its social features are the moat ([0003](decisions/0003-own-the-core-integrate-the-leaves.md)).
- **Libraries, not platforms.** Generic parts come off the shelf. Only the thin core is custom ([0011](decisions/0011-libraries-not-platforms.md)).
- **Fail loudly.** Integrations rot. Surface failures through health status, fixture tests and failed-job triage, rather than trying to self-heal.
- **No workflow builder.** Simple "when X, call action Y" behaviour is enough. The long tail goes to an n8n sidecar.

## Scope

- **Core loop:** share or paste a URL → classify → triage → create a typed record and/or call a destination ([0005](decisions/0005-mvp-url-inbox.md)). Build order: [roadmap](roadmap.md).
- **Later:** bill emails → bill records; Google Calendar/Todoist aggregation; dashboards; digests; a configurable UI.
- **Out for now:** finance. If it returns, it will be a destination; the hub won't model a ledger.

## External systems

| System                                   | Role                            | Notes                                                                                                                                                                                                                                          |
| ---------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Recitree** (Andrew's app)              | Destination                     | OpenAPI at `https://recitree.akucz.com/api/openapi.json`, `x-api-key`. `POST /recipes/import-url` accepts web pages and TikTok links.                                                                                                          |
| **VB / Vagabonds** (Andrew's app, NSFW)  | Destination, NSFW workspace     | OpenAPI at `https://vb.xdogbane.com/v1/api`, `x-api-key`. `POST /v1/api/wishlist/url` and `/collection/url`.                                                                                                                                   |
| **ScrapeLoom** (Andrew's TS library)     | Signals and scraping            | Declarative JSON definitions, `inspect()`, fixture tests. **Must stay LLM-free.**                                                                                                                                                              |
| **Scrape Weaver** (ScrapeLoom's service) | Websites and OAuth accounts     | Sites with no API, their logins, sessions, bridge and capabilities, and OAuth tokens, via `@scrapeloom/client` with a scoped grant per workspace ([0038](decisions/0038-scrape-weaver.md), [0039](decisions/0039-weaver-connect-sessions.md)). |
| Google Calendar, Todoist                 | Integrate                       | Destinations and dashboard sources                                                                                                                                                                                                             |
| Sofa, Beli, RYOT                         | Replaced                        | One-time import. Sofa has a CSV/Markdown export; Beli has no API or export (manual entry or a GDPR request).                                                                                                                                   |
| Goodreads                                | Replaced as the source of truth | Optional back-sync by generating a Goodreads import CSV (no API).                                                                                                                                                                              |
| Notion                                   | Demoted                         | Not used as a structured store                                                                                                                                                                                                                 |
