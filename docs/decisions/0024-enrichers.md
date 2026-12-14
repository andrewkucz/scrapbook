# 0024 — Enrichers as data: HTTP search/lookup or ScrapeLoom, mapped to fields

Accepted

Implements "Enrichers bound to types" from the roadmap, the Enricher capability in [0004](0004-storage-postgres-with-metadata-layer.md) and the glossary, and the enrichment sources in [stack](../stack.md) (TMDB, OpenLibrary, Google Places, ScrapeLoom).

## Decision

**An enricher is configuration, not code** (`enrichers.*`, table `enrichers`). Services are presets (`core/src/seeds/enricher-presets.json`), so a new source is a config change, never a deploy ([0004](0004-storage-postgres-with-metadata-layer.md): "if this needs a deploy, the design has failed").

- Each enricher belongs to one **type**, with:
  - a `provider` key (for external refs and accounts);
  - a `kind`;
  - an optional `refField` (an externalRef field that stores the pick);
  - an optional `query` (JSONata over `{record}`; default `record.title`);
  - a `mapping` (JSONata over `{payload, candidate, record}` → values by field key);
  - an optional account;
  - `overwrite` (default off).
- **`http`:**
  - `search {method, url, headers, body?, results, candidate}` turns a query into candidates `{id, title, subtitle, image, url}`.
  - `lookup {method, url, result?}` fetches the full payload for a picked id. Without a lookup, the search result is the payload.
  - `linkTemplate` builds the external ref's link.
  - URLs substitute `{query}` / `{id}` (URL-encoded; ids keep `/` so composite ids like `kind/123` work). Bodies are JSONata.
- **`scrapeloom`:** runs a ScrapeLoom library definition that takes a `url` (`page-metadata`, `article`, `product`, `event`, …) on the record's URL field. The output is the payload. There's no search; the URL is the identity.
- **Credentials** come from an account whose provider equals the enricher's, resolved through `AccountCredentialResolver` and applied like connector requests (API key header or query, bearer, basic). Keys never appear in configs.

**The flow is always reviewed.** It's an explicit action on one record (web and iOS):

1. **search**, with an editable query;
2. **preview**: the payload, plus each change as field / current / proposed, with `apply` on by default only for empty fields (or every field if `overwrite`) and the ref field;
3. **apply**: the chosen fields only. It writes through `updateRecord` (validation, title, external refs) and fires triggers like any edit.

- Mapped text goes through the same per-kind conversion as importers. Labels become choice keys, including lists for multi-selects. Numeric strings become numbers, and so on. Unknown keys and relation fields are ignored.
- **refresh** re-runs a stored ref without searching: the lookup by id (HTTP) or the definition on the URL (ScrapeLoom).
- Presets: Open Library (no key), TMDB (bearer token), Google Places (API key header), Page metadata (ScrapeLoom). Each preset's mapping names the field keys it assumes; you adjust them to your type, with the preview to check.
- Tests use fixtures and a fake fetch only. Nothing calls the real services.

## Consequences

- Any JSON API with a search endpoint can be an enricher without code. APIs that need multi-step auth (OAuth) work through accounts, like connectors.
- Enrichment isn't automatic yet. Running an enricher when the inbox creates a record with a known ref (or URL) is a small follow-up on top of `refresh`.

## Revisit when

Automatic enrichment on capture is wanted, or a source needs pagination or several calls per lookup (then a ScrapeLoom definition, which supports multi-step extraction, is the better home).
