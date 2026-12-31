# 0040 — More field kinds: money

Accepted

Builds kinds that [0004](0004-storage-postgres-with-metadata-layer.md) listed and [0016](0016-types-lite-implementation.md) left out.

## Decision

**`money`**

- The value is a plain JSON number, in the field's `currency` option (ISO 4217, default `USD`). Sorting, conditions (`record.price > 100`), totals and SQL then work like any number. The SQL view column is `numeric`.
- One field holds one currency. Amounts in another currency need a second field. Changing the option relabels saved amounts; it doesn't convert them, and the editor says so.
- Text is parsed as people and exports write it: `$1,234.50`, `1.234,50 €`, `EUR 12`, `(5.00)`. Text naming another currency is refused, so it's flagged rather than relabelled. `$` and `¥` are shared by several currencies, so they're accepted for any.
- As text (exports, kind changes) it's the bare number, like `number` with a unit.
