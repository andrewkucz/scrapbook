# 0005 — MVP core loop: the URL inbox

Accepted. Built after types-lite and one destination ([roadmap](../roadmap.md)).

## Decision

One inbox accepts URLs from anywhere: web paste, iOS share sheet, API; later email and bots.

1. **Capture** immediately as an untyped `InboxItem` (url, source, workspace, timestamp). Capture never fails or blocks.
2. **Normalize:** resolve short links (`vm.tiktok.com`), strip tracking params, dedupe.
3. **Classify** with the hub's own classifier ([0010](0010-classification-first-class.md)).
4. **Propose** actions with confidence, e.g. Import to Recitree, Add to VB wishlist/collection, Restaurant (want to go), Watchlist, Just save.
5. **Triage:** rule outcomes and confident LLM picks auto-apply. Everything else waits for a one-tap decision, and any decision can become a rule.
6. **Execute** as a pg-boss job with retries. The result links back to the inbox item.

Detect items that belong in another workspace (e.g. a VB link pasted in Personal) and offer to move them.

**Not in the MVP:** workflow builder, configurable dashboard, bill emails, calendar/Todoist aggregation.
