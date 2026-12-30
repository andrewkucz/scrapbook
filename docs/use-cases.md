# Use cases

Flows the design must support. Each one must be **configured** from generic parts (sources, rules, routes, mappings, destinations), not hand-coded. ★ = core loop (phase 3). This is a target, not a status: what's missing is in the roadmap under [Not built](roadmap.md#not-built).

## Inbound: URL inbox

- ★ Recipe page or TikTok → classify (TikTok oEmbed caption → recipe?) → Recitree `import-url`
- ★ VB-supported NSFW link → VB wishlist or collection (one-tap choice), NSFW workspace
- ★ Google Maps / Beli / restaurant site → Restaurant record, status "want to go"; enrich from Places or JSON-LD
- ★ IMDb / Letterboxd / TMDB / Goodreads → Media record, status "want"; enrich from TMDB or OpenLibrary
- ★ Article → bookmark, status unread
- Non-recipe video → triage: watchlist, restaurant, or just save
- Product link → wishlist

## Inbound: other sources

- Browser extension or bookmarklet → inbox
- Email forward to `save@` → links extracted into the inbox
- RSS / newsletters → inbox (optionally filtered); ScrapeLoom handles the feeds
- Message-to-self bot (Telegram, Discord) → inbox
- Todoist tasks tagged `@triage` → inbox, then completed in Todoist
- Saved posts (TikTok, Instagram, YouTube, Reddit, X) → batch into the inbox via export, ScrapeLoom or n8n (fragile; keep it out of core)
- One-time imports: Sofa CSV, Goodreads CSV, Letterboxd, RYOT, Notion

## Outbound

- Triage decision → call a destination
- Restaurant "want to go" + date → Google Calendar event
- Media with a release date → calendar event or Todoist task
- Bill with a due date → Todoist task; completing the task marks the bill paid (two-way sync)
- Any record → "copy as curl" / webhook
- Digest (unread bookmarks, releases, bills due) → email or Todoist
- Books finished or rated → Goodreads-format CSV
- Scheduled export of a workspace (backup, Obsidian-readable)

## Dashboard

- Today: calendar events, Todoist due items, bills due, nearby "want to go" restaurants
- Media: in progress, recently finished, upcoming
- Inbox health: untriaged count, routed by rule vs by hand

## Implication

Most outbound flows are either a push on a triage decision or "record of type T reaches state S → call action A". Build that small generic mechanism, not a workflow builder.
