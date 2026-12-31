# 0042 — On-demand field indexes

Accepted

Builds the expression indexes that [0004](0004-storage-postgres-with-metadata-layer.md) planned, for the filters in [0041](0041-record-filters.md).

## Context

Record data is JSONB with one GIN index. That index answers "contains this value", so multi-select filters use it. Comparisons ("before today", "more than 5", "within 5 km") read every record of the type. That's fast for thousands of records and slow for hundreds of thousands.

## Decision

- A field has an `indexed` flag, "Index for filters" in the type editor, for kinds with one comparable value: number, money, duration, rating, rank, date, datetime, select, status (btree) and geo (GiST on a `point`). It's off by default: each index costs disk and slows every write a little.
- The index is **partial**, for one type's live records: `on records ((<expression>)) where type_id = '…' and deleted_at is null`. The expression is `comparableSql`, which filters use as well. The two must stay the same or Postgres won't use the index; a test checks the query plan for each kind.
- **Indexes follow the type.** They're synced in the same transaction as the type's SQL view. The name (`sbf_<type id>_<hash of the definition>`) changes when the definition does, so a renamed key or changed kind replaces its index. Deleting a type drops them, and a sweep drops those of types that went with their workspace. They aren't in the Drizzle schema.
- **Lenient data can't break a write.** Unreadable values index as NULL, and choice values are cut at 100 characters, since btree refuses very long entries. `sb_try_date` now treats `today` and similar words as unreadable: an index would freeze their meaning.
- Creating an index blocks record writes while it builds. That's under a second at this scale, so it isn't `concurrently`, which can't run in a transaction.

## Not indexed

- Text (`contains` needs trigrams), and "isn't" filters, which match most records anyway.
- Sorting. Sorts order the raw JSONB value, as before.
- Relations and multi-selects already have indexes that their filters use.

## Revisit when

Building an index blocks writes noticeably, or sorting a large type is slow.
