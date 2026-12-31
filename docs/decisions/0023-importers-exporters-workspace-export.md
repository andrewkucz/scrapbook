# 0023 — Importers, exporters and workspace exports

Accepted

Implements the "Importer / Exporter" capability from [0004](0004-storage-postgres-with-metadata-layer.md) and the glossary, the one-time imports and back-sync CSVs in [use cases](../use-cases.md), and the scheduled workspace export from the roadmap. Mappings are JSONata, like destinations and rules ([stack](../stack.md)).

## Decision

**Importers** (`importers.*`, tables `importers`, `import_runs`)

- An importer is a type, a format (CSV for now), a JSONata mapping over `{row, index, file}` (where `row` maps headers to cell text) and an optional **match field**.
- `inspect` reads a file's headers and suggests a mapping. A header matches a field by key or name, ignoring case and punctuation. A mapped url or externalRef field is suggested as the match field.
- Cell text is converted per field kind through the kind's `fromText`: numbers, dates in common formats, choices by key or label, comma lists for multi-selects. Text that doesn't convert is kept as is, so the record saves with an issue instead of losing data (lenient, [0004](0004-storage-postgres-with-metadata-layer.md)). Empty cells are left out. Keys that aren't fields of the type are dropped.
- **Re-runnable:** with a match field, a row whose value matches an existing record of the type updates only the fields that changed, or does nothing if none did. ExternalRefs match by id. Rows without a match create records, and later rows in the same file match those.
- `preview` shows what the first rows would become (create, update, unchanged, error) without writing.
- Runs are pg-boss jobs. The file (≤ 5 MB, ≤ 20,000 rows) is kept on the run row until it finishes. Each run records counts (created, updated, unchanged, failed, invalid) and the first 50 errors by row.
- **Imports don't fire triggers.** They're bulk loads, not events, like type migrations ([0020](0020-outbound-automation.md)). Records keep `source {kind: "import", importerId, runId, row}`.

**Exporters** (`exporters.*`, table `exporters`)

- An exporter is a type, a format (CSV or JSON), a JSONata mapping from the record shape destinations see (`{record, workspace}`) to one row, an optional JSONata **filter**, and an optional column order.
- Running one returns the file to the caller (`{filename, contentType, content}`); nothing is stored. Records whose mapping fails are left out and reported.
- **Templates** are seed data (`core/src/seeds/export-templates.json`), not code: "All fields", a Goodreads import CSV and a Letterboxd import CSV. They name the field keys they assume, and you adjust them to your type. That's the back-sync from [0003](0003-own-the-core-integrate-the-leaves.md): the hub generates the service's import file.

**Workspace exports** (`exports.*`, table `workspace_exports`, `GET /api/exports/{id}`)

- A zip containing:
  - `files/<id>/<name>`: uploaded files ([0040](0040-more-field-kinds.md)).
  - `workspace.json`: types, records (data and link ids), routes, rules, views, destinations, triggers, importers, exporters. **No accounts or credentials.**
  - `csv/<type>.csv`: one table per type, values as their text form.
  - `markdown/<type>/<title>.md`: one note per record, with YAML front matter, long text as sections, and relations as `[[wikilinks]]`. Readable in Obsidian.
- Built by a job and written to `EXPORT_DIR` (a Docker volume in compose). The owner downloads with their session.
- Schedule per workspace in settings: `exportSchedule` off, daily or weekly, and `exportKeep` (default 7). An hourly cron starts due exports and prunes scheduled exports beyond the newest N. Manual exports stay until deleted.
- This complements `pg_dump` backups ([0006](0006-runtime-vps-postgres-pgboss.md)): it's per workspace, portable, and human-readable. A restore-from-export importer is later.

## Consequences

- Importing from any app is a configuration problem (a mapping), never a code change, as long as the app exports CSV.
- The CSV parser is ~80 lines of our own (RFC 4180, delimiter sniffing, BOM) instead of a dependency; zipping uses `fflate`.
- Export files live on local disk. Off-site copies come from backing up the volume (or from S3 later).

## Revisit when

Imports need JSON or API sources (add a format), exports need to go off-site automatically (S3 target), or a restore path from `workspace.json` is needed.
