# Glossary

Use the first column in code, the API, MCP and docs, and the second in the UI ([0036](decisions/0036-navigation-and-in-app-help.md)); a bold UI name marks where they differ. Avoid the word "adapter".

Other UI-only names: the decision log is **Sorting history**, evals are **Accuracy tests**, the run log is the **Send log**, a workspace export is a **Backup**, the dashboard is **Home**.

| Term (code, API, docs)  | In the UI           | Meaning                                                                                                                                    |
| ----------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Workspace**           | Workspace           | Top-level switchable container (e.g. Personal, NSFW). Owns types, records, routes, rules, accounts and views.                              |
| **Type**                | Type                | User-defined record shape (e.g. "Movie"). Stored as data.                                                                                  |
| **Field kind**          | Field kind          | Coded building block for fields (text, rating, status, relation, geo…). Every type is built from this closed set.                          |
| **Trait**               | Trait               | Reusable bundle of fields (e.g. Trackable = status + started + finished), copied into a type when the type is created.                     |
| **Record**              | Record              | One item of a type, or untyped.                                                                                                            |
| **View**                | View                | A way to display records (table, board, calendar, map…), bound to fields by field kind.                                                    |
| **Inbox item**          | Inbox item          | Captured input (URL, email, share) that hasn't been triaged yet.                                                                           |
| **Signal**              | Signal              | Fact gathered about an inbox item (title, caption, JSON-LD `@type`, host…), usually via ScrapeLoom.                                        |
| **Route**               | **Category**        | Configured target for an inbox item: create a record of type X and/or send to a destination. Routes can be grouped (Media › Movie).        |
| **Rule**                | Rule                | Deterministic user-configured filter: condition → one route, or a narrowed set of candidates. Always auto-applied.                         |
| **Classifier**          | **Sorting**         | The rules → signals → LLM cascade that picks a route.                                                                                      |
| **Triage**              | Triage              | Human review of anything not auto-applied.                                                                                                 |
| **Connector**           | **App**             | Code implementing `ActionProvider` for an external system (openapi, native, webhook, mcp…).                                                |
| **Account**             | Account             | Credentials for one external system, scoped to a workspace. A workspace can have several per provider.                                     |
| **Action**              | Action              | One connector operation (e.g. `recitree.recipes.importUrl`), with an input schema and an effect (read, write or destructive).              |
| **Destination**         | Destination         | Config: action + account + mapping.                                                                                                        |
| **Source**              | Source              | Something that produces inbox items or records (share sheet, email, feed, poller).                                                         |
| **Mapping**             | Mapping             | JSONata expression that transforms one shape into another (record → action input, import row → record).                                    |
| **Enricher**            | **Lookup**          | Fills fields from an external reference (TMDB, OpenLibrary, Places, ScrapeLoom).                                                           |
| **Importer / Exporter** | **Import / Export** | Configurable bulk movement: a format + a mapping (e.g. any CSV → type; type → Goodreads CSV).                                              |
| **Site**                | **Website**         | A website you sign in to: a start page and domains, with sign-in definitions, login accounts and their sessions.                           |
| **Sign-in definition**  | Sign-in definition  | Versioned data that says how to sign in to a site: steps, a success check and a session check. Drafts are tested before use.               |
| **Login account**       | Login account       | An account with a username, an optional password and TOTP secret, for a site. Requests use its session, never its password.                |
| **Session**             | Session             | A login account's captured browser state (cookies, storage), sealed; sent as the `session` credential to the site's domains only.          |
| **Bridge**              | Bridge              | The local app that runs a browser for the hub: signs in, inspects pages, lets the person take over. Not an "agent".                        |
| **Site run**            | Site run            | One inspection, sign-in, recording or capability test, with its log, screenshot and waiting state.                                         |
| **Capability**          | Capability          | A versioned, tested operation on a site (an HTTP request or a browser workflow), exposed as an action `site:<provider>:<key>`.             |
| **Recording**           | Recording           | A site run where the person does a task once in the bridge's window; its redacted requests are drafted into capabilities.                  |
| **Fixture**             | Fixture             | A capability's recorded input, redacted response and expected output, replayed offline on save and in tests.                               |
| **Drift**               | Degraded            | A capability that worked and now returns output that doesn't fit its schema (or a status it didn't before); Ask AI to fix offers a repair. |
| **Pack** _(future)_     | Pack                | Shareable bundle of types, traits, routes, rules, mappings, importers and ScrapeLoom definitions.                                          |
