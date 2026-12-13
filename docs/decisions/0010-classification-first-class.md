# 0010 — Classifier: rules → signals → LLM (route labels only)

Accepted

## Decision

The hub decides what an item is. **Destinations never classify.** A destination failure (e.g. Recitree returning 422) only flags the item as misclassified.

**Routes are the label set.** Each route is config scoped to a workspace: label, one-line description, optional examples, and a target (a type to create and/or a destination). Routes can be grouped, and the classifier always ends on a **leaf**. Adding a route immediately makes it a candidate, with no code involved. Implicit routes: **Just save** (untyped record) and **Ask me**.

Initial routes: **Recipe**, **Restaurant**, **Media** › {**Book**, **TV show**, **Movie**}.

**Cascade:**

```
URL → normalize (short links, tracking params, dedupe)
    → RULES     condition → route (done) | narrow (candidate set)
    → SIGNALS   ScrapeLoom: JSON-LD @type, Open Graph, oEmbed caption, title, site
    → LLM       only if more than one candidate remains (or nothing matched)
    → apply or TRIAGE
```

- **Rules** are user-configured and stored as data, with JSONata conditions over URL host/path, signals and source. They are evaluated in priority order and **always auto-apply**. Examples: `maps.google.*` → Restaurant; `goodreads.com` → Book; `tiktok.com` → narrow to {Recipe, Restaurant, Media}; `imdb.com/title` → narrow to {TV show, Movie}.
- **Signals** come from ScrapeLoom definitions, which are deterministic and fixture-tested. For TikTok, `https://www.tiktok.com/oembed?url=…` returns the caption and hashtags as `title`. TikTok has said this endpoint will be deprecated, so keep it isolated in one definition.
- **LLM:**
  - Input: URL + signals, never raw HTML.
  - Output: structured `{ route, confidence, reason }`, limited to the current candidate leaf routes as an enum. The prompt holds the route descriptions plus a few recent triage examples. No tools.
  - **Auto-apply at confidence ≥ 0.6**, configurable globally and per route. Below that, the item goes to triage with the suggestion pre-selected. Self-reported confidence is poorly calibrated, so tune the threshold against the decision log.
  - **OpenRouter**, model configurable, default **`anthropic/claude-sonnet-5.5`**. Pin the explicit id, not the `~…-latest` alias. Set reasoning effort low and don't send `temperature` (it's rejected). Use `require_parameters: true` so only endpoints that support structured outputs are used. Expected cost is about $0.005 per call.
  - No embeddings for now.
- **AI off** (per workspace; NSFW defaults to off): ambiguous items go straight to triage. NSFW routing relies on rules, since VB hosts are a known set.

**Learning:** log every decision (signals, candidates, suggestion, model, final choice). That log drives:

- an **eval harness** that replays it against a new model or prompt before switching;
- **rule suggestions**.

The same classifier also works for other text inputs: email subjects, RSS items, Todoist tasks, agent proposals.

## Revisit when

Per-route accuracy is poor (tune descriptions/examples, change the model, consider embeddings), or ambiguous items pile up in triage.
