# 0027 — Automatic enrichment on capture

Accepted

Extends [0024](0024-enrichers.md) with "automatic enrichment on capture" from the roadmap.

## Decision

- **Each enricher has `auto`:**
  - `off`, the default;
  - `single`: apply only when the search finds exactly one candidate. A ScrapeLoom enricher always finds one, because the URL is the identity;
  - `first`: apply the top candidate.
- **When it runs:** a capture that creates a typed record (an inbox decision, by rule, model or hand) or an accepted agent proposal queues `enrichers.auto` for the record, but only if its type has an auto enricher. Hand-made records, imports and restores don't. For those, the explicit Enrich action stays the way.
- **The job** runs the type's auto enrichers in creation order, so each sees the result of the one before. Each one searches with the enricher's default query, picks a candidate, and applies the **default choices**: empty fields only, or every mapped field if the enricher overwrites, plus the ref field. This is the same rule as the reviewed flow, just without the review. Changed records fire triggers as an ordinary update would.
- **Captures never wait or fail.** The job runs after the record exists, with no retries. Each enricher's outcome (`applied` with the changed fields, `skipped` with a reason such as "2 possible matches", or `failed` with the error) is written to `records.source.enrichment`, where the record page can show it. A route that also sends to a destination sends the record as captured; it doesn't wait for enrichment.

## Why

- Picking a search result automatically can be wrong. `single` makes the safe case automatic. `first` is an explicit opt-in for sources whose top hit is reliable for how the user captures (e.g. links to the source's own pages). Filling only empty fields means a wrong pick never overwrites what was captured, and the ref can be corrected with the normal Enrich action.
- No AI is involved; it works with AI off.

## Revisit when

- Destinations need enriched data: run enrichment before the send step for routes that have both.
