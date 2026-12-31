# 0021 — View kinds: saved views bound to fields by kind

Accepted

Implements the view kinds from [0004](0004-storage-postgres-with-metadata-layer.md) (table, list, gallery, board, calendar, map, ranked) with the libraries in [stack](../stack.md).

## Decision

**Saved views** (`views.*`, table `views`)

- A view belongs to one type. It has a kind, a name, a position (tab order) and a config. It holds no records; it's a way of showing them.
- Every type also has an implicit table, so a type with no saved views still works. A type kept as a list has an implicit list before it. Saved views appear as extra tabs.
- The config binds **fields by id**, so renaming a field or changing its key keeps the view working:
  - `fields`: fields shown (table columns, card lines); `sort: {field, dir}` (a field id or `_title`/`_createdAt`/`_updatedAt`/`_position`).
  - Board: `groupBy`, a **status** or **select** field (one column per choice, plus "None"); `hideEmptyGroups`.
  - Calendar: `date`, and optionally `endDate`, both **date** or **datetime** fields ([0040](0040-more-field-kinds.md)).
  - List: no bindings. It's edited in place, one line per record ([0043](0043-lists.md)).
  - Gallery: `image`, an **image**, **url** or **file** field (optional; cards without a picture show the title).
  - Map: `geo`, a **geo** field.
  - Ranked: `rank`, a **rank** field.
- Bindings are by **field kind**, never by type or domain. Which kinds a type can show follows from its fields (`viewKindsFor`).
- Saving checks the config against the type's fields and rejects a mismatch. A later field change (deleting the bound field) doesn't break the read: the view comes back with `issues`, and the UI asks for a new field.
- The shared definitions (`VIEW_KIND_INFO`, `viewIssues`, `defaultViewConfig`, `viewSort`) live in `@scrapbook/fields/views`, so web and iOS agree.

**Two new field kinds**

- `geo`: `{lat, lng, label?}`. It accepts `"lat, lng"`, map links containing `@lat,lng` or `q=lat,lng`, and `latitude`/`lon`/`longitude` spellings. In the SQL view it's a `jsonb` column.
- `rank`: a number where lower comes first. In the SQL view it's `numeric`.

**Interactions write ordinary record updates**

- Dragging a board card to another column sets the group field (`records.update`). Rescheduling on the calendar sets the date. Both fire triggers like any edit, so "moved to Done → send" works.
- Dragging in a ranked view calls `records.rank {typeId, field, ids}`. It puts the records in the given order, numbers all ranked records 1…n and skips those whose rank didn't change. Ranked records missing from `ids`, because a filter hides them, keep their place among the others. Each change goes through `updateRecord` and fires triggers. Unranked records are listed after ranked ones; dragging one in ranks it.
- Views load records through `records.list`, with the view's filters and sort. Tables and galleries load 50 at a time and lists 500 (Previous/Next on the web, more on scrolling on iOS). Boards, calendars, maps and ranked lists need all their records at once, so they load up to 500 and say when there are more.
- **Filters** (`filters`, [0041](0041-record-filters.md)) name fields by id, like the rest of the config, and are checked like bindings: a deleted field or choice shows up in `issues`. The web editor sets them and stores the browser's time zone on date filters; iOS applies them and doesn't edit views. A line above the records says what's filtered.

**Libraries** (web, [stack](../stack.md)): table via TanStack Table (existing), board and ranked via dnd-kit, calendar via FullCalendar, map via MapLibre GL with OpenFreeMap tiles, gallery in CSS. Each is a thin wrapper that takes records plus the bound fields. iOS shows the same saved views natively and doesn't mirror the web UI.

## Consequences

- Adding a view kind means adding it to `VIEW_KINDS` with its bindings, plus one wrapper per app. No schema change.
- Ranks are dense integers, so a drag can rewrite many records. That's fine at personal scale; fractional ranks are the fix if it ever isn't.
- Map tiles come from OpenFreeMap at view time; there's no API key and no server-side call.

## Revisit when

A board, calendar, map or ranked list outgrows 500 records even with a filter. A calendar would load by visible month first.
