# 0041 — Record filters

Accepted

Builds the per-kind filter operators that [0004](0004-storage-postgres-with-metadata-layer.md) planned.

## Context

`records.list` could search titles and sort. Anything else meant loading every record and filtering in the client, or writing SQL against the type's view.

## Decision

`records.list` takes `filters`: a list of `{field, op, value}` that must **all** match. The same list works over RPC, in the REST query string and in the MCP tool `search_records`.

| Kinds                                 | Operators                                 |
| ------------------------------------- | ----------------------------------------- |
| text, longText, url, image            | `contains`, `notContains`, `eq`, `ne`     |
| file                                  | `contains`, `notContains` (the file name) |
| number, money, duration, rating, rank | `eq`, `ne`, `lt`, `lte`, `gt`, `gte`      |
| date, datetime                        | the same                                  |
| select, status                        | `in`, `notIn`                             |
| multiSelect, relation                 | `in` (any of), `all`, `notIn`             |
| externalRef                           | `eq`, `ne` (the id)                       |
| geo                                   | `near` `{lat, lng, km}`                   |
| every kind                            | `empty`, `notEmpty`                       |

- `_title`, `_createdAt` and `_updatedAt` filter like a text and two datetime fields, and work without a type.
- **Text ignores case**, and `%` and `_` are ordinary characters.
- **Values are read like typed text**: `1h 30m`, `€5`, a choice's key or label. A value the kind can't read is an error that says what to send, not an empty result.
- **Days** are `2026-12-31`, `today` or `today+7` / `today-30`, so a saved filter keeps moving. Against a `datetime`, a day means the whole day. The filter's `timeZone` decides where days start; without one it's the field's zone, or UTC.
- **Negations include records without a value**: "isn't done" lists records with no status.
- **Lenient data never breaks a query.** A stored value the kind can't read matches only negations, and isn't "empty".
- Relations match links to records that still exist.
- `near` is a great-circle distance in plain Postgres, without PostGIS. It handles the date line and the poles.

**Code.** `packages/fields/src/filters.ts` has the operators, labels and value parsing (client-safe, so editors use it too). `packages/core/src/filters.ts` turns the result into SQL. `comparableSql` in `packages/fields/src/sql.ts` is the one expression per kind for comparing.

## Not included

- "Any of these filters" (OR) and groups. `in` covers the common case.
- Filters on a linked record's fields.
- Dashboard tiles and triggers keep their JSONata conditions, which can do more but load records first.

## Revisit when

A real question needs OR or a linked record's field and the type's SQL view isn't a good enough answer.
