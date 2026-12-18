# 0002 — AI is optional

Accepted. Amended by [0034](0034-ai-drafts-site-sign-ins.md): AI is a standard step in site integrations.

## Decision

- Every core feature works with AI off: types, records, workspaces, inbox, rules, triage, destinations, dashboard.
- AI sits behind a narrow interface and is toggled per workspace. NSFW defaults to off. Allowed uses:
  - **Classify** (in use, [0010](0010-classification-first-class.md)): choose route labels. No tools; output is constrained.
  - **Extract** (later, e.g. bill emails): unstructured text → a typed record draft, validated against the type's JSON Schema. No tools.
  - **Draft site sign-ins and capabilities** (in use, [0034](0034-ai-drafts-site-sign-ins.md)): value-free page outlines → a definition draft, validated and tested by a real sign-in before use. No tools, no secrets.
- No embedded "self-healing" LLM. Broken connectors and ScrapeLoom definitions **fail loudly** (validation errors, fixture diffs, health page, failed-job triage). Fixes are written at dev time, against fixtures.
- Agents are clients, never the engine ([0008](0008-agent-positioning-system-of-record.md)). The hub never runs an agent loop over untrusted input.
- Every AI call is logged: input, output, model.

## Why

LLM failures are silently wrong, whereas code failures are loud. Keeping models tool-less avoids combining private data, untrusted input and outbound calls in one place. Rules learned from triage give most of the routing value deterministically.
