# 0025 — Dashboard tiles as query + template; reviewed trait update diffs

Accepted

Implements two "Later" items from the [roadmap](../roadmap.md): "Dashboard tiles defined as a query + template" (the Dashboard section of [use cases](../use-cases.md)) and "Trait update diffs: review and apply trait changes per type" (left open by [0016](0016-types-lite-implementation.md)).

## Decision

**Dashboard tiles** (`dashboard.*`, table `dashboard_tiles`, ordered by `position`). A tile is data. Like exporters and rules, it holds no code and needs no deploy.

- **Kinds:**
  - `records`: the first `limit` (default 10, max 50) matching records of one type, each with a title and an optional line.
  - `count`: how many records of one type match.
  - `inbox`: untriaged (`triage`, which includes agent proposals), pending (`new` and `classified`) and failed items, plus final decisions in the last `days` (default 7) split by rule, model and hand. Decisions that only sent an item to triage don't count.
- **Query:**
  - `typeId`;
  - `filter`, an optional JSONata condition (only `true` matches);
  - `sort`, a field key or `_title` / `_createdAt` / `_updatedAt`, default `_updatedAt desc`.
- **Template:** optional JSONata that yields one line of text. Non-strings are stringified.
- **Expression input:** filters and templates see the record exactly as exporters and destination mappings do (`{record, workspace}`), plus:
  - `today`, a `YYYY-MM-DD` string in the caller's time zone (`timeZone`, which clients send from the device; default UTC, unknown zones fall back to UTC);
  - `now`, an ISO timestamp.

  So "due today or earlier" is `record.data.due <= today`.

- **Rendering:**
  - **On every read; nothing is cached.** Without a filter, the database counts and pages. With a filter, records are read in pages in the tile's sort order and tested in process. At most 2,000 are scanned, and `truncated` reports when that cap was hit. That is fine for a personal workspace; a tile that needs more should be a saved view.
  - **Failures stay per tile.** Expressions are compiled on save, so invalid JSONata is a 400. A tile whose expression fails at render, or whose type was deleted, reports `error` and the rest of the dashboard still renders.
  - **`dashboard.preview`** renders an unsaved tile for the editor.
- **Out of scope:**
  - Tiles over integrated apps (calendar events, external to-dos) wait for those destinations and the hub mirror.
  - "Nearby" needs a distance function and the device's location; it is not in the expression input yet.

**Trait update diffs** (`traits.outdated`, `traits.diff`, `traits.applyDiff`).

- **Provenance:** a trait field copied into a type now records the trait's own field id, `trait: {id, version, fieldId}`. Matching uses `fieldId`, so a key renamed in the trait shows as an update, not a remove plus an add. Copies made before this have no `fieldId` and fall back to matching by key.
- **The diff** compares the trait's current fields with the type's copy. It is two-way: the current trait against the current type, with no stored history of old trait versions. Each change has a stable id:
  - `add`: the trait has a field the type lacks.
  - `update`: the copy differs in `name`, `key`, `kind`, `options`, `required` or `description` (`hidden` is the type's own choice and is kept).
  - `adopt`: the type has an untagged field with the same key. Applying tags it and takes the trait's definition. This is how a trait is attached to an existing type.
  - `remove`: the type has a field from the trait that the trait no longer has.

  Changes that convert values, clash with another key or take a field from another trait carry a `warning`.

- **Applying is an ordinary `types.update`.** Renames and kind changes go through the `types.migrate` job exactly as hand edits do: values that can't convert are flagged, never dropped.
  - **Declined changes stop counting as updates.** Every field still tagged with the trait is stamped with the trait's current version, so declined changes stop appearing in `outdated`. They still show if the diff is opened again.
  - **Stale reviews are rejected.** `applyDiff` carries the trait `version` it reviewed and returns 409 if the trait has changed since. Change ids that no longer exist are a 400.
- **Editing a trait still never touches a type on its own.** [0016](0016-types-lite-implementation.md)'s copy-on-create rule stands; this only adds a reviewed path to pull changes in.

## Why

- Tiles reuse the expression language and record shape that exporters, rules and mappings already use, so there's one thing to learn, and AI stays out of it.
- A two-way diff needs no trait history table. Its limit is that it can't tell "the type changed this on purpose" from "the trait changed it"; declining the update covers local edits.

## Revisit when

- The dashboard gets slow: translate simple filters to SQL before considering a cache.
- Types routinely diverge from their traits on purpose: store trait versions and make the diff three-way.
