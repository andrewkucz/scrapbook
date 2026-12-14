# 0018 — Inbox, rules and classifier as built

Accepted

Implements [0005](0005-mvp-url-inbox.md) and [0010](0010-classification-first-class.md) for Phase 3.

## Decision

**Capture** (`inbox.capture`, `POST /api/v1/inbox`)

- One insert and a queued `inbox.process` job. Nothing on the capture path touches the network, so the share sheet, web paste and API calls return in milliseconds, and a well-formed request never fails.
- Input is a `url` and/or `text`. The URL is the first `http(s)` URL in either one, or bare-domain text like `example.com/page`. Text without a URL is captured as a note.
- `source` records where the item came from, e.g. `{kind: "share", app: "TikTok"}`, `{kind: "web"}`. `kind` defaults to `api`.
- Normalization happens twice: a cheap synchronous pass at capture, for an early duplicate check, and a full pass in the job, after short links are resolved.

**Normalize** (`packages/signals/src/url.ts`)

- Uses normalize-url with:
  - https, no `www.`, no fragment, no trailing slash, sorted query;
  - a curated list of tracking parameters (`utm_*`, `fbclid`, `gclid`, `igsh`, `si`, …);
  - per-host rules. Share links on TikTok and Instagram drop the whole query; X, IMDb, Amazon and others drop known parameters.
  - Not ClearURLs, because it is LGPL.
- Short links on known shortener hosts and paths (`vm.tiktok.com`, `tiktok.com/t/…`, `t.co`, `bit.ly`, `maps.app.goo.gl`, `amzn.to`, …) are followed with `redirect: "manual"`. That's at most 5 hops, with no page downloads.
- **Dedupe:** an item whose normalized URL matches an earlier item gets `duplicateOf`. A duplicate never auto-applies; it goes to triage with its suggestion.

**Signals** (`packages/signals/src/signals.ts`)

- All signals come from ScrapeLoom definitions. They are data, run with a shared memoizing fetch, so the page is downloaded once:
  - `page-signals`: the curated `page-metadata` core fields (title, description, image, site name, `og:type`, author, canonical URL) plus every JSON-LD `@type` (`jsonLdTypes`).
  - `oembed-endpoint`: known providers' oEmbed endpoints, listed in `oembed-providers.json` (TikTok, YouTube, Vimeo, Spotify, SoundCloud, Reddit, X, Flickr). This is how video captions and hashtags arrive even when the page itself blocks bots. TikTok's endpoint is one row in that table, as 0010 asks.
  - `oembed`: the curated discovery definition, for other pages that advertise an endpoint.
- Every failure is recorded in `signals.errors`, e.g. bot protection or timeouts, and processing continues. Signals never block an item.

**Routes**

- Each route has a label, a description and examples, which are shown to the LLM, plus an optional `typeId`, `destinationId`, `recordMap` and per-route `autoApplyThreshold`. Routes form a tree via `parent_id`.
  - A route with children is a group. Items always end on a leaf.
  - Rules may name groups; groups expand to their leaves.
- Applying a route:
  - **type**: create a record. The data comes from `recordMap`, JSONata over `{url, signals, item}`. If there's no mapping, it's filled automatically: the title field gets the signals title, then the first URL, image and description-like long-text fields.
  - **destination**: queue a send. It sends the record if one was created, otherwise the URL. The run carries `inbox_item_id`.
  - **neither**, or **Just save**: an untyped record with title, URL, image and description.
- `routes.addStarter` adds seed data from `packages/core/src/seeds/starter-routes.json`: the initial routes from 0010 and their example host rules. It is idempotent by key and rule name. Targets are left for the user.

**Rules**

- A rule is a JSONata condition over `{url, host, path, query, text, source, signals}`, with an outcome: `route {routeId}` or `narrow {routeIds}`.
- Rules run in priority order, lower first. The first matching `route` rule wins. Matching `narrow` rules before it intersect the candidate set.
  - A narrow that would empty the set is ignored.
  - If narrowing leaves exactly one leaf, it counts as decided by the last narrowing rule.
- Rules always auto-apply.
- Broken or erroring conditions never match. They are checked for syntax on save, and evaluation times out after 500 ms.
- "Remember for this host" in triage adds `host = "<host>" → route` at priority 10.
- `rules.test` evaluates a condition against an inbox item's stored context, or a typed URL (normalized only, with no network). It also returns what the saved rules would decide.

**LLM step** (`packages/core/src/classifier.ts`)

- Runs only when rules didn't decide, at least one candidate remains, the workspace has AI on (`settings.aiEnabled`, default on) and the server has `OPENROUTER_API_KEY`. Otherwise the item goes straight to triage. Everything works with AI off.
- The request is OpenRouter chat completions:
  - `response_format` is a strict `json_schema` whose `route` enum is exactly the candidate route keys. The output is `{route, confidence, reason}`.
  - `reasoning: {effort: "low"}`, no `temperature`, and `provider.require_parameters: true`.
  - The model comes from `CLASSIFIER_MODEL` (default `anthropic/claude-sonnet-5.5`).
- The prompt contains:
  - the URL, the shared text and selected signals (never HTML);
  - each candidate's path, description and up to 5 examples;
  - up to 6 recent hand-made choices among those candidates as few-shot examples.
- Auto-apply happens when confidence ≥ the route's threshold, else the workspace's `autoApplyThreshold`, else 0.6.
- A pick goes to triage instead, with `needsApproval`, when its destination has `requireApproval` (the default). Applying it then takes one tap ("Approve").
- An answer outside the enum, an HTTP error or a timeout leaves the item in triage with the error. Nothing is retried.

**Logging**

- `ai_calls` stores every LLM call: purpose, model, request, response, error, duration and usage.
- `decision_log` stores every decision: rule (auto), LLM (auto-applied, or a suggestion sent to triage, as `final_kind: triage`), and user (`route`, `save`, `dismiss`). Each row has signals, candidates, the suggestion, the model, the rule and the final route.
- An item that reaches triage with nothing decided, because AI is off and several candidates remain, gets its row when the user decides.
- `inbox.stats` counts items filed in the last 30 days by rule, LLM and user. `rules.list` reports each rule's hits.

**Statuses**

- `new` → `triage` | `done` | `failed`. `dismissed` is set by hand.
- `failed` means applying failed: record creation threw, or the destination's run failed for good. The run's final failure flags the item, because ADR 0010 treats a destination rejecting an item as a sign of misclassification. A later successful retry clears it. Failed items can be decided again.
- `done` items can't be re-decided or reprocessed, to avoid filing twice.

**Other workspaces**

- When no rule in the current workspace matched, the owner's other workspaces' rules are evaluated against the same context. The first match is offered as `otherWorkspace`.
- `inbox.move` re-creates the item, keeping its id, in the target workspace and processes it there.

**Clients**

- **Web**: `/inbox`, with capture by Enter or by pasting anywhere, one-tap triage and keyboard shortcuts. Also `/routes`, `/rules` with a test panel, `/decisions`, and the AI section of workspace settings.
- **iOS**: the share sheet via `expo-sharing`, an offline capture queue, and an inbox list with one-tap triage.

## Consequences

- Classification quality depends on route descriptions and examples, which are plain config. The decision log is the input for the later eval harness and rule suggestions.
- New signal sources are new definitions or new rows in `oembed-providers.json`, not code.
- ScrapeLoom is pinned at 1.2.0 from npm. `page-signals` uses only the core `page-metadata` fields, so a page that breaks an unused field can't break signals (1.1.0 had such a `keywords` bug; 1.2.0 fixes it).
