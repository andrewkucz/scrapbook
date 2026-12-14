# 0029 — JSON and API importer sources

Accepted

Extends the CSV importers of [0023](0023-importers-exporters-workspace-export.md) with "JSON/API importer sources" from the roadmap.

## Decision

- **Formats:** importers have a `format`:
  - `csv`, as before;
  - `json`, an uploaded file;
  - `api`, a URL fetched with GET on each run.

  Everything after reading the rows is shared: the JSONata `mapping` over `{row, index, file}`, coercion to field kinds (text through `fromText`, label lists to choice keys), the match field for re-runs, the preview, the run log, and no triggers.

- **Rows:**
  - **`rows` expression:** JSON and API sources pick their rows with an optional JSONata expression over the document, e.g. `results` or `data.items[active]`.
  - **Without one:** the document itself if it's an array, or its only array of objects.
  - **Non-object items** become `{value}`.
  - **Columns** (for `inspect` and the suggested mapping) are the top-level keys of the first 50 rows. Values keep their JSON types, so numbers and nested objects (e.g. an `{provider, id}` external ref) pass through.
- **API source:**
  - **Request:** `{url, headers}`, plus an optional **account**. Its credential is applied like a connector request (API key, bearer, basic) through `AccountCredentialResolver`; keys never live in the importer.
  - **Limits:** 30 s timeout, 5 MB response, 20,000 rows.
  - **Errors:** a non-2xx answer is an error showing the host and status.
  - **Runs:** `importers.run` without a file fetches the source; its `filename` is the URL. Inspect and preview fetch too, so the editor works against live data.
- **Schedule:** API importers can run `hourly` or `daily` (`schedule`, default `off`). The hourly cron `importers.scheduled` starts every due importer: the last run started more than 55 minutes ago for hourly, 23 hours for daily. A fetch that fails is recorded as a failed run, so the importer page shows why, and it is tried again next period.
- Restore ([0026](0026-workspace-restore.md)) clears an importer's account like a destination's and lists it in the warnings.

## Why

- Most "import from an app" needs are an API endpoint that returns JSON. Reusing the importer pipeline gives re-runnable, matchable, previewable syncs without connector code, and keeps credentials in accounts.

## Revisit when

- Sources page: follow a `next` link or cursor until the end (a `next` JSONata over the response).
