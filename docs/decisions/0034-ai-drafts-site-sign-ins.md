# 0034 — AI drafts site sign-ins

Superseded by [0038](0038-scrape-weaver.md): sign-in drafts are Scrape Weaver's, and the hub's only AI is the classifier again ([0002](0002-ai-is-optional.md)).

## Decision

- **AI is a standard step in site integrations,** not an optional extra. The owner decided this for sites and, next, their capabilities ([0035](0035-site-capabilities.md)). [0002](0002-ai-is-optional.md) still holds for the rest of the hub. Manual setup stays: a definition can always be written, pasted or detected, and a site works without a model, with only detection's drafts.
- **What the AI does:** it drafts sign-in definitions.
  - Every inspection asks the proposer for a draft next to the detected one (`useAi` defaults to true).
  - **Ask AI** on a site drafts again from the latest inspection.
  - **Ask AI to fix the definition** on a failed sign-in revises the definition, using that run's log, page outlines and check result.
- **One tool-less call per draft:** OpenRouter with a strict JSON schema, logged in `ai_calls` with purpose `site-auth`. Drafts get their own model, `SITES_MODEL` (default `anthropic/claude-opus-5.5`), not the classifier's: they're rare, need more reasoning than picking a route, and a bad draft costs a sign-in attempt. There's no loop and the model can't act: it returns data.
- **What the model sees:** value-free page outlines of the pages the bridge visited (headings, messages, forms and fields by type, name, label and placeholder; buttons; sign-in links; frame hosts; CAPTCHA providers), with URLs stripped of query values. Also the method, path and status of sign-in requests, and, when revising, the current definition, the run's log and its check result.
- **What it never sees:** passwords, usernames typed into pages, TOTP secrets, cookies, storage, headers' values, screenshots, or field values.
- **What keeps a wrong answer harmless:**
  - The proposal is turned into a definition and validated like any other, including the domain rules ([0033](0033-sites-sign-in-sessions.md)).
  - It's saved as a draft. Only a sign-in that works with it, watched by the person, can make it active.
  - **Credential domains in an AI draft must be on the site or be hosts the bridge actually visited.** Page text reaches the model, so a page could ask it to send the password elsewhere; such a draft is refused before it's saved.
- **When AI isn't available** (no `OPENROUTER_API_KEY`, or AI off for the workspace), inspections note why and keep the detected draft, and the AI buttons are hidden.

## Why

- Sign-in pages vary endlessly: identifier-first flows, identity providers, consent banners, odd markup. Detection handles the plain form; a model reads the rest well.
- [0002](0002-ai-is-optional.md)'s worry is silent wrongness. Here the output is a definition that's validated, bounded to the site's domains, and proven by a real sign-in before anything relies on it. A wrong draft fails, loudly, while the person watches.

## Revisit when

- Capabilities send network captures to the model: request and response bodies need their own redaction rules ([0035](0035-site-capabilities.md)).
