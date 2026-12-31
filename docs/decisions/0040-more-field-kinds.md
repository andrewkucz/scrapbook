# 0040 — More field kinds: money, datetime, duration, file

Accepted

Builds kinds that [0004](0004-storage-postgres-with-metadata-layer.md) listed and [0016](0016-types-lite-implementation.md) left out.

## Decision

**`money`**

- The value is a plain JSON number, in the field's `currency` option (ISO 4217, default `USD`). Sorting, conditions (`record.price > 100`), totals and SQL then work like any number. The SQL view column is `numeric`.
- One field holds one currency. Amounts in another currency need a second field. Changing the option relabels saved amounts; it doesn't convert them, and the editor says so.
- Text is parsed as people and exports write it: `$1,234.50`, `1.234,50 €`, `EUR 12`, `(5.00)`. Text naming another currency is refused, so it's flagged rather than relabelled. `$` and `¥` are shared by several currencies, so they're accepted for any.
- As text (exports, kind changes) it's the bare number, like `number` with a unit.

**`datetime`**

- The value is an instant in one fixed UTC format, `YYYY-MM-DDTHH:mm:ss.sssZ`, so values sort and compare correctly as text. The SQL view column is `timestamptz` (through `sb_try_timestamptz`, which gives NULL instead of breaking the view).
- The field's `timeZone` option (IANA, default `UTC`; the web editor starts with the browser's) says how to read text without an offset, such as `2026-07-01 18:30` in a CSV. It also decides which day a time falls on when converting to and from `date`.
- Web and iOS show and edit times in the viewer's own zone.
- On write, only ISO-shaped text is parsed. Looser text (`Jul 1, 2026 6:30 PM`) is parsed in imports, lookups and kind changes, where guessing is expected.
- Calendar views can bind `date` or `datetime` fields. A `datetime` gives a timed event; moving it to another day keeps its clock time.

**`duration`**

- The value is a plain number in the field's `unit` option (`seconds`, `minutes`, `hours` or `days`; default `minutes`), like `money` and its currency. An API that says `runtime: 120` in minutes maps straight in, and `record.runtime > 90` reads naturally. Changing the unit relabels saved values; it doesn't convert them.
- Text is parsed as `1h 30m`, `1:30` (h:mm), `1:30:00`, `1h30`, `2 days` or ISO 8601 (`PT1H30M`). ISO years, months and weeks are refused, since their length isn't fixed or `M` would be ambiguous. A bare number is in the field's unit.
- The SQL view column is `interval`. As text it's the bare number.

**`file`**

- One uploaded file per field. Upload first (`files.upload`, `POST /api/v1/files`, multipart, up to 50 MB), then save the returned value or just its id. On save the hub fills in name, type and size from the upload, ignoring what the caller sent, and flags a file that isn't in the workspace.
- The value is `{id, name, contentType, size}`; the SQL view column is `jsonb`. As text it's the file name. A file field can't become another kind: that would drop the only reference to the file.
- A `files` row describes each upload. Bytes are on disk at `FILES_DIR/<workspace id>/<file id>`, a Docker volume of its own in compose. The original name is never used as a path.
- `GET /api/files/{id}` serves the bytes to the owner (session or API key). Only images, PDFs, plain text, audio and video open in place. Everything else downloads as `application/octet-stream`, because an HTML or SVG upload would otherwise run on the app's origin.
- Uploading happens when a file is picked, before the record is saved. A daily job (`files.cleanup`) deletes uploads older than a day that no record or waiting proposal references. Deleted records still count as references, since they stay in the database.
- Workspace exports carry the files (`files/<id>/<name>`), and a restore makes its own copies. A restore upload may be up to 1 GB. Exports and restores hold the zip in memory.
- Gallery views can use a file field; only uploaded images show as the picture.
- iOS picks, uploads and previews with `expo-file-system` (the system picker and Quick Look), which Expo already links.

## Revisit when

- Uploads add up to more than fits comfortably in memory for an export: stream the zip, or keep files in S3.
- A field needs several files: add `multiple`, as relations have.
