# 0040 — More field kinds: money, datetime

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
