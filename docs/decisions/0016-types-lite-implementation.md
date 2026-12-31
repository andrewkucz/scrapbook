# 0016 — Types lite: how fields, records and views are stored

Accepted

Implements [0004](0004-storage-postgres-with-metadata-layer.md) for the Phase 1 field kinds.

## Decision

**Field lists**

- A field is `{id, key, name, kind, options, required, hidden, description?, trait?: {id, version}}`. `id` is stable (a uuid), and `key` (`[a-z][a-z0-9_]{0,39}`) is what records use as the JSONB key. Renaming a key keeps the `id`, which is how a change is recognised as a rename rather than a remove plus an add.
- Zod schemas live in `@scrapbook/fields/defs`, which has no server dependencies so web and mobile import it directly. The full package (`@scrapbook/fields`) adds the kind registry: per-kind JSON Schema, normalize, text round-trip (`toText` / `fromText`), SQL column expression, and converters.
- Type keys and workspace keys are fixed once created. They name the SQL view, and changing them would break anything outside reading those views. Display names can change freely.
- Type settings: `titleField` (the **display field** in the UI; defaults to the first text field), `strict`, `description`, `list` ([0043](0043-lists.md)). An update that sends settings replaces them all.

**Traits**

- Stored in a `traits` table (workspace-scoped, `version` bumped on every edit). Creating a type from traits copies their fields with fresh ids and tags each copy `trait: {id, version}`. Editing a trait never touches existing types; reviewing and applying a trait diff per type is a later roadmap item.
- Every workspace gets a seeded **Trackable** trait (status want / in progress / done, started, finished) once, recorded by `workspaces.settings.seeded`. This also runs at boot for workspaces created before the seed existed.
- Traits can't hold relation fields, because a relation's target is a specific type.

**Records**

- `data` holds only non-empty values, keyed by field key. Unknown keys are preserved. Relation values never stay in `data`: on write they are split out into `links` (`field_key`, `position`). On read they are injected back as ids, and a `relations` map gives `{id, title, typeId}`.
- Validation is Ajv 2020 against a JSON Schema generated from the field list. Issues are `{field, message}`, with at most one issue per field. Lenient types save with `valid=false`; `strict` types reject the write with `400` and `data.issues`.
- Relation targets must exist in the same workspace and be of the configured type. Bad ids are dropped and reported as an issue, never stored. `externalRef` values that point at something another record already holds are flagged as a duplicate issue rather than rejected.
- `title` is derived from the title field (or `Untitled`) and feeds the generated `search` tsvector.
- Delete is a soft delete (`deleted_at`); a record's external refs are removed so the ids can be reused.

**Type changes**

- `types.update` compares the old and new field lists by id (added, removed, renamed, kind changed, options changed). Edits to fields or settings bump `version`.
- Renames, kind changes and option changes run as the `types.migrate` pg-boss job (`jobId` is returned). It renames JSONB keys in two steps through a temporary key, so swapping two keys is safe; it moves `links.field_key` for relation renames, converts values with the kind converters, then re-validates every record of the type. Values that fail to convert keep their original value and are flagged, never dropped.
- `types.previewKindChange` shows sample conversions before saving.
- A type can be deleted only when it has no live records and no relation field elsewhere points at it.

**SQL views**

- Each workspace has a Postgres schema `ws_<workspace key>`. Each type gets a view `ws_<workspace key>.<type key>` with system columns `_id`, `_title`, `_valid`, `_created_at`, `_updated_at`, plus one typed column per non-relation field: numbers and ratings as `numeric`, dates as `date`, multi-selects as `text[]`, everything else as `text` or `jsonb`.
- Dates go through `public.sb_try_date(text)`, which returns NULL for unparseable values so one bad record can't break the whole view.
- Views are recreated whenever a type's fields change, and dropped with the type.

**UI**

- Forms and table cells come from per-kind modules (`apps/web/src/fields`, `apps/mobile/fields`) driven by the same field list. No form library is used.

## Why

Keeping relations out of JSONB and keying fields by a stable id makes renames and conversions mechanical. Running them as jobs keeps large types from blocking a request. Typed SQL views give external tools real columns without adding DDL per type.

## Revisit when

A trait change needs to reach existing types (trait diff UI), or a type gets large enough that view or JSONB performance hurts ([0004](0004-storage-postgres-with-metadata-layer.md)).
