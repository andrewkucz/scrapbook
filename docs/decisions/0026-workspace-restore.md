# 0026 — Restore a workspace export as a new workspace

Accepted

Completes the backup half of [0023](0023-importers-exporters-workspace-export.md), and covers "restore from a workspace export" from the roadmap.

## Decision

- **`workspaces.restore`** takes the export zip, or its `workspace.json`, as a file upload (up to 1 GB, uploaded files included) and an optional name. It always creates a **new** workspace owned by the caller, named "<name> (restored)" by default with a free key. It never merges into an existing workspace.
- **Every id is replaced.** Ids are global, and the original workspace may still exist in the same database. A map from old id to new id is built over everything in the export:
  - types, traits, records, routes, rules, views, connectors, destinations, triggers, importers, exporters, enrichers, dashboard tiles.

  Every string in the config rows that equals an old id is rewritten through the map. That covers the typed columns, and also references inside JSON such as a relation's `targetTypeId`, a rule outcome's `routeId`, a field's `trait.id` and a tile's `typeId`. Record `data` is user content and is copied as is. Relations come back through `links`, not through the ids in `data`.

- **Credentials are never in exports, so accounts aren't restored.** Any `…Id` column that points outside the export (destination and enricher accounts) is cleared, and the response lists a warning for each, e.g. 'destinations "X" needs its account connected again'.
- **Everything goes in one transaction**, in dependency order:
  1. traits, types, connectors, destinations;
  2. routes, parents first;
  3. rules, records, links, external refs;
  4. views, triggers, importers, exporters, enrichers, tiles.

  If anything fails, the new workspace and its SQL schema are deleted, so nothing is left half-restored. Afterwards each type's SQL view is created, and every record is revalidated, which recomputes titles, validity and external-ref clashes.

- **Default traits:** when the export has traits, the default ones aren't seeded next to them.
- **Not restored:** inbox items, the decision log, runs, AI calls and agent tokens. They are history, not data, and the export doesn't contain them.
- **Format:** the export gains `traits`, `connectors`, `enrichers`, `dashboardTiles`, and each record's `externalRefs`, all in format version 1. Older version-1 files without these keys still restore. Higher versions are refused.

## Why

- Restoring into a new workspace makes it safe to try at any time, including next to the original. Merging would need conflict rules for every table, and nobody has asked for it.
- Rewriting ids by value, without a per-table list of reference columns, keeps working as tables gain new references. It is safe because the ids are random UUIDs.

## Revisit when

- Exports need to restore into another deployment's newer schema: add per-version upgrade steps before the insert.
