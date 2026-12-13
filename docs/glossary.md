# Glossary

Use these terms in code and UI. Avoid the word "adapter".

| Term                    | Meaning                                                                                                                             |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Workspace**           | Top-level switchable container (e.g. Personal, NSFW). Owns types, records, routes, rules, accounts and views.                       |
| **Type**                | User-defined record shape (e.g. "Movie"). Stored as data.                                                                           |
| **Field kind**          | Coded building block for fields (text, rating, status, relation, geo…). Every type is built from this closed set.                   |
| **Trait**               | Reusable bundle of fields (e.g. Trackable = status + started + finished), copied into a type when the type is created.              |
| **Record**              | One item of a type, or untyped.                                                                                                     |
| **View**                | A way to display records (table, board, calendar, map…), bound to fields by field kind.                                             |
| **Inbox item**          | Captured input (URL, email, share) that hasn't been triaged yet.                                                                    |
| **Signal**              | Fact gathered about an inbox item (title, caption, JSON-LD `@type`, host…), usually via ScrapeLoom.                                 |
| **Route**               | Configured target for an inbox item: create a record of type X and/or send to a destination. Routes can be grouped (Media › Movie). |
| **Rule**                | Deterministic user-configured filter: condition → one route, or a narrowed set of candidates. Always auto-applied.                  |
| **Classifier**          | The rules → signals → LLM cascade that picks a route.                                                                               |
| **Triage**              | Human review of anything not auto-applied.                                                                                          |
| **Connector**           | Code implementing `ActionProvider` for an external system (openapi, native, webhook, mcp…).                                         |
| **Account**             | Credentials for one external system, scoped to a workspace. A workspace can have several per provider.                              |
| **Action**              | One connector operation (e.g. `recitree.recipes.importUrl`), with an input schema and an effect (read, write or destructive).       |
| **Destination**         | Config: action + account + mapping.                                                                                                 |
| **Source**              | Something that produces inbox items or records (share sheet, email, feed, poller).                                                  |
| **Mapping**             | JSONata expression that transforms one shape into another (record → action input, import row → record).                             |
| **Enricher**            | Fills fields from an external reference (TMDB, OpenLibrary, Places, ScrapeLoom).                                                    |
| **Importer / Exporter** | Configurable bulk movement: a format + a mapping (e.g. any CSV → type; type → Goodreads CSV).                                       |
| **Pack** _(future)_     | Shareable bundle of types, traits, routes, rules, mappings, importers and ScrapeLoom definitions.                                   |
