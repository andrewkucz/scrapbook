# Glossary

Use the first column in code, the API, MCP and docs, and the second in the UI ([0036](decisions/0036-navigation-and-in-app-help.md)); a bold UI name marks where they differ. Avoid the word "adapter".

Other UI-only names: the decision log is **Sorting history**, evals are **Accuracy tests**, the run log is the **Send log**, a workspace export is a **Backup**, the dashboard is **Home**.

| Term (code, API, docs)  | In the UI             | Meaning                                                                                                                                  |
| ----------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Workspace**           | Workspace             | Top-level switchable container (e.g. Personal, NSFW). Owns types, records, routes, rules, accounts and views.                            |
| **Type**                | Type                  | User-defined record shape (e.g. "Movie"). Stored as data.                                                                                |
| **Field kind**          | Field kind            | Coded building block for fields (text, rating, status, relation, geo…). Every type is built from this closed set.                        |
| **Trait**               | Trait                 | Reusable bundle of fields (e.g. Trackable = status + started + finished), copied into a type when the type is created.                   |
| **Record**              | Record                | One item of a type, or untyped.                                                                                                          |
| **View**                | View                  | A way to display records (table, board, calendar, map…), bound to fields by field kind.                                                  |
| **Inbox item**          | Inbox item            | Captured input (URL, email, share) that hasn't been triaged yet.                                                                         |
| **Signal**              | Signal                | Fact gathered about an inbox item (title, caption, JSON-LD `@type`, host…), usually via ScrapeLoom.                                      |
| **Route**               | **Category**          | Configured target for an inbox item: create a record of type X and/or send to a destination. Routes can be grouped (Media › Movie).      |
| **Rule**                | Rule                  | Deterministic user-configured filter: condition → one route, or a narrowed set of candidates. Always auto-applied.                       |
| **Classifier**          | **Sorting**           | The rules → signals → LLM cascade that picks a route.                                                                                    |
| **Triage**              | Triage                | Human review of anything not auto-applied.                                                                                               |
| **Connector**           | **App**               | Code implementing `ActionProvider` for an external system (openapi, native, webhook, mcp…).                                              |
| **Account**             | Account               | Credentials for one external system, scoped to a workspace. A workspace can have several per provider.                                   |
| **Action**              | Action                | One connector operation (e.g. `recitree.recipes.importUrl`), with an input schema and an effect (read, write or destructive).            |
| **Destination**         | Destination           | Config: action + account + mapping.                                                                                                      |
| **Source**              | Source                | Something that produces inbox items or records (share sheet, email, feed, poller).                                                       |
| **Mapping**             | Mapping               | JSONata expression that transforms one shape into another (record → action input, import row → record).                                  |
| **Enricher**            | **Lookup**            | Fills fields from an external reference (TMDB, OpenLibrary, Places, ScrapeLoom).                                                         |
| **Importer / Exporter** | **Import / Export**   | Configurable bulk movement: a format + a mapping (e.g. any CSV → type; type → Goodreads CSV).                                            |
| **Site**                | **Website**           | A website with no API, linked from Scrape Weaver as a `site` connector. Weaver keeps its sign-in, logins, sessions and capabilities.     |
| **Connection**          | Login / OAuth account | A Scrape Weaver login for a site, or an OAuth account of an app. Linked here as an account; its secrets and tokens stay in Weaver.       |
| **Capability**          | Capability            | An operation on a site, recorded and tested in Scrape Weaver, run here as an action `site:<provider>:<key>`.                             |
| **Scrape Weaver**       | Scrape Weaver         | The ScrapeLoom service that signs in on your behalf: websites, the bridge, sessions and OAuth ([0038](decisions/0038-scrape-weaver.md)). |
| **Pack** _(future)_     | Pack                  | Shareable bundle of types, traits, routes, rules, mappings, importers and ScrapeLoom definitions.                                        |
