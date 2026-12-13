# 0019 — Learning loop: rule suggestions, sightings, evals

Accepted

Builds on [0010](0010-classification-first-class.md) and [0018](0018-inbox-rules-classifier.md): the decision log is the input for improving routing.

## Decision

**Rule suggestions** (`rules.suggestions`)

- A host is suggested when, in the last 90 days, at least 3 of its items were filed to the same route with at least 80% agreement.
  - "Filed" means decided by hand, or by an auto-applied LLM pick. Rule decisions are excluded, since they're already rules.
  - Each item counts once, with its latest decision.
- A host is skipped when today's rules already decide its latest item.
- The suggestion carries a ready-made `rules.create` payload (`host = "<host>"` → route), which the UI creates in one click.
- Dismissed suggestions are stored in the workspace settings (`dismissedRuleSuggestions`, last 500 kept) and stay dismissed.

**Sightings** (`inbox.sightings`, "Where have I seen this URL?")

- Searches by the item's normalized and raw URL, across the owner's workspaces. Workspaces hidden from search are skipped, except the current one.
  - **Inbox items:** same URL.
  - **Records:** any string value anywhere in `data` equal to the URL (a `jsonb_path_exists` filter), or the capture's `source.url`.
  - **Destination sends:** the run's trigger URL.
- Results are newest first, up to 20 per kind per workspace. Clients link only to rows in the current workspace.

**Evals** (`evals.start` / `evals.list` / `evals.get`; job `classifier.eval`)

- The ground truth is hand-made route decisions where a real choice existed: 2+ candidates, latest per item, up to `limit` (max 500).
- Each case is replayed with the prompt the inbox would build today:
  - logged signals, URL and text;
  - the logged candidates that still exist;
  - few-shot history from decisions made _before_ the replayed one, never including the item itself.
- AI calls are logged in `ai_calls` with purpose `eval`. Each case is a paid call, so the UI says so and `limit` caps it.
- Results are stored per case in `classifier_evals.cases`, updated after every case: progress shows live, and a crashed job resumes where it stopped. They're summarised as:
  - accuracy;
  - precision at the workspace's auto-apply threshold ("of what would have been auto-applied, how much was right");
  - coverage at that threshold;
  - per-route accuracy.
- Evals need `OPENROUTER_API_KEY`; without it, `evals.start` returns 400.

## Consequences

- Switching `CLASSIFIER_MODEL`, or tuning the threshold, is checked against your own data first.
- The routing improves without code: route descriptions and examples, rules and the threshold are all config.
