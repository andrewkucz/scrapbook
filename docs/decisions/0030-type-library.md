# 0030 — Type library

Accepted

## Decision

- **Templates are data:** `packages/core/src/seeds/type-templates.json` holds ready-made types: name, icon, description, title field, fields and views. No type names appear in code, so [0004](0004-storage-postgres-with-metadata-layer.md) still holds.
- **Adding copies:** `POST /types/templates/{key}` creates an ordinary type and its views in one transaction. Nothing links back, so a later template change never reaches existing types. Adding a template again makes a second type (`key_2`, "Name 2").
- **Field ids are the keys:** a template field's id is its key, so view configs can name fields by key in the JSON.
- **Keys match the other seeds:** template fields use the keys that the enricher presets ([0024](0024-enrichers.md)) and export templates ([0023](0023-importers-exporters-workspace-export.md)) assume. A test runs each preset's mapping against its template.

## Why

- An empty Types page is a poor start, and the presets only work without edits when the field keys line up.
- Copying matches how traits work on create ([0025](0025-dashboard-tiles-and-trait-diffs.md)): your types never change under you.

## Revisit when

- Packs arrive (types plus routes, rules and mappings), or users want to save their own types as templates.
