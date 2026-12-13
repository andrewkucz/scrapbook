# 0003 — Own the core and the data; integrate the leaves

Accepted

## Decision

- **Build:** the inbox and triage, routes and rules, types and records per workspace, connected accounts, the personal API, views and dashboard, generated forms.
- **Replace** by modelling them as configured types (enrichment from TMDB, OpenLibrary/Google Books, IGDB, Google Places, plus a one-time import): RYOT, Beli, Sofa, Goodreads, and Notion-as-database.
- **Integrate:** Google Calendar, Todoist, Recitree, VB.
- **The hub is the source of truth.** An external service keeps a role only where being on it is the moat (the social side of Goodreads). Even then, sync goes hub → service at most, usually by **generating the service's import CSV**.
- Where cheap, mirror or index integrated apps into the hub (one search; the data survives a vendor dying).
- Use an n8n sidecar for automation beyond simple "inputs → outputs". No workflow builder.
- Finance: out of scope for now.

**Per-domain test:** if the value is in my data's shape and views, replace the app. If it's in the app's specialist features, integrate and mirror.

## Revisit when

An integrated app dies, or a replaced domain turns out to need specialist features.
