# 0043 — Lists: a type with one text field, edited as lines

Accepted

## Decision

**A list is a type** with `settings.list`, not a new kind of thing. It starts with one text field, key `text`. Its items are ordinary records, so search, categories, imports, exports, triggers, SQL and MCP work on them unchanged.

- `types.create` with `settings.list` and no fields adds that field. A list needs only a name; if its key is taken it becomes `name_2`.
- **Growing one is adding fields.** Nothing converts. While there's only the one field (`isPlainList`), the UI doesn't mention fields, records, tables or SQL. With more, items open as records, show their first other fields beside the text, and the list has a Table tab and saved views.
- `settings.list` can be switched on or off for any type ("Keep as a list" in its settings).
- A list is deleted with its items (`types.delete` with `withRecords`), after a confirmation. Other types still have to be empty first.

**The display field** is the existing `settings.titleField`, called that in the UI. Its value is a record's title and what a list shows. Text typed into a list goes into it.

- Text goes through the field kind's `fromText`, so a choice matches by its label and `1,200` becomes a number. What doesn't convert is kept and flagged, like any other record.
- A relation or a file can't be typed. With one of those as its display field, a list is read-only.

**Manual order** is `records.position`, a column rather than a rank field: a list has an order without having a field for it.

- Sort by `_position`. NULL means never placed: after the placed ones, oldest first. So records made any other way land at the end with no extra work.
- A move numbers the type's records 1…n in one statement. It isn't an edit: `updated_at` stays, and triggers don't fire.
- Exports carry the position, and restores keep it.

**API:** `records.addItems` (`POST /types/{typeId}/items`: texts, and which record they go after), `records.setText`, `records.move`. They work for any type.

**UI**

- **Lists** is a sidebar section with its own page. A list's pages keep their `/types/…` URLs; `navPath` places them under Lists.
- The `list` view kind is the same editable list, for any type. Dragging needs the manual order, the default for new list views. A list loads 500 at a time.
- Web: Enter adds an item below, pasted lines become items without their bullets, clearing an item deletes it (with Undo), Alt+arrows or the grip move it. Deleting an item with more than its text asks first.
- iOS: a last line to add on, tap to edit the text (or open the record once there are other fields), swipe to delete, Edit to drag.

## Why

- A separate list entity would need its own copy of everything records have, and a migration the day an item needs a second field.
- Ranks ([0021](0021-view-kinds.md)) are data: visible, exported and firing triggers. The order of a shopping list isn't.

## Revisit when

- Items need nesting or checkboxes (a checkbox is a new field kind).
- Lists outgrow a few thousand items: a move rewrites every position after it.
