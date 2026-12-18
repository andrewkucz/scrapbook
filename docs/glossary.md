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
| **Site**                | A website you sign in to: a start page and domains, with sign-in definitions, login accounts and their sessions.                    |
| **Sign-in definition**  | Versioned data that says how to sign in to a site: steps, a success check and a session check. Drafts are tested before use.        |
| **Login account**       | An account with a username, an optional password and TOTP secret, for a site. Requests use its session, never its password.         |
| **Session**             | A login account's captured browser state (cookies, storage), sealed; sent as the `session` credential to the site's domains only.   |
| **Bridge**              | The local app that runs a browser for the hub: signs in, inspects pages, lets the person take over. Not an "agent".                 |
| **Site run**            | One inspection or sign-in through the bridge, with its log, screenshot and waiting state.                                           |
| **Capability** _(next)_ | A versioned, tested operation on a site (an HTTP request or a browser workflow), exposed as an action.                              |
| **Pack** _(future)_     | Shareable bundle of types, traits, routes, rules, mappings, importers and ScrapeLoom definitions.                                   |
