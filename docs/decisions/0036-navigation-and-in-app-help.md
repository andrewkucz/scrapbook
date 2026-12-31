# 0036 — Navigation by data flow, plain UI names, in-app help

Accepted

## Decision

**The sidebar follows the data**, in → sorted → stored → out, with eleven entries instead of twenty-two. Pages that belong together are tabs of one section; their URLs don't change.

| Group | Section         | Tabs (URL)                                                                                     |
| ----- | --------------- | ---------------------------------------------------------------------------------------------- |
|       | Home            | (`/dashboard`)                                                                                 |
|       | Inbox           | (`/inbox`)                                                                                     |
|       | Map             | (`/map`)                                                                                       |
| Data  | Lists           | (`/lists`); each list's own pages are under `/types` ([0043](0043-lists.md))                   |
| Data  | Types           | Types, Traits, Lookups (`/enrichers`), Library, Needs fixing                                   |
| Flow  | Sorting         | Categories (`/routes`), Rules, History (`/decisions`), Accuracy (`/decisions/evals`)           |
| Flow  | Sending         | Destinations, Triggers, Digests, Send log (`/runs`)                                            |
| Flow  | Import & export | Imports (`/importers`), Exports (`/exporters`), Backup (`/settings/export`)                    |
| Setup | Connections     | Apps (`/connectors`), Websites (`/sites`), Bridge, Agent access (`/settings/agents`), API keys |
| Setup | Settings        | (`/settings/workspace`)                                                                        |
|       | Guide           | (`/help`), in the sidebar footer                                                               |

- `lib/nav.ts` is the single source: sections, tabs, extra path prefixes (`/records` belongs to Types) and each page's help topic. The longest matching prefix decides the current section and tab, which drive the sidebar highlight, the breadcrumb (group › section › tab) and the tab strip (shown on a tab's own page, not on detail pages).

**UI names may differ from code names.** The UI uses the plainest word; code, the API, MCP and the ADRs keep theirs. The [glossary](../glossary.md) lists both. Renamed in the UI: route → **category**, connector → **app**, site → **website**, enricher → **lookup**, decision log → **sorting history**, eval → **accuracy test**, runs → **send log**, importer/exporter → **import/export**, workspace export → **backup**, dashboard → **Home**.

**Every page explains itself with a real example.** `lib/help.ts` holds one topic per concept: a tagline, what it does, a worked example drawn from real flows (Recitree, IMDb, TMDB, n8n, Goodreads, ntfy), what feeds it and what it feeds, and its API name.

- The header's **About this page** button opens the current tab's topic in a dialog; related topics open in place.
- `<Term id>` makes any word in a page's text open its topic.
- `/help` ("How scrapbook works") lists every topic by stage, with one end-to-end flow.
- Help text is seed-style content: examples name real services, code never branches on them.

## Why

Twenty-two sidebar items with names like Routes, Rules, Triggers, Connectors, Destinations and Sites made it hard to tell what did what, and several names collided (a "route" is also a URL; "agents" vs the bridge; "export" vs exporters). Grouping by where the data is in its life answers "where do I configure X" without new concepts, and keeping URLs and code names avoids a rename across the contract, database, MCP and mobile app for no behavioural gain.

## Revisit when

- A section outgrows its tabs (more than five), or a tab is used from several places.
- Code names drift far enough from UI names that the glossary's two columns confuse more than they help: then rename in code too.
