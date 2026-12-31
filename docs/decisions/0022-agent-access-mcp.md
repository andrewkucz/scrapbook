# 0022 — Agent access: workspace tokens, a read-only MCP server, proposals in triage

Accepted

Implements stages 2 and 3 of [0008](0008-agent-positioning-system-of-record.md) with the MCP TypeScript SDK ([stack](../stack.md)), and resolves the "workspace-scoped keys" item in [0014](0014-request-context.md) for agents.

## Decision

**Tokens** (`agents.tokens/createToken/deleteToken`, table `agent_tokens`)

- An agent token belongs to **one workspace**: the one it was created in. It never sees another. There is no "all workspaces" token.
- Tokens look like `sbm_<43 chars>`. Only a SHA-256 hash is stored, the token is shown once, and its first characters (`prefix`) identify it in the UI. Deleting a token revokes it.
- A workspace hidden from search (e.g. NSFW) needs `allowHidden: true` to get a token. That is the "explicitly enabled" from 0008.
- `canPropose` (off by default) adds the proposal tools. Reading is always allowed.
- `last_used_at` is updated at most once a minute.
- Agent tokens are separate from Better Auth API keys. API keys act as the user across workspaces through the full API. Agent tokens only reach `/api/mcp`.

**MCP server** (`packages/mcp`, `POST /api/mcp`)

- Streamable HTTP in **stateless** mode with JSON responses. Each request resolves `Authorization: Bearer sbm_…` to a workspace and gets a fresh server. There are no sessions to store.
- Read tools, generated from the type definitions:
  - `list_types`: keys, names, record counts, fields (kind, choices), and the JSON Schema for record data (the same schema Ajv validates with).
  - `search_records`: by type key, title search, filters ([0041](0041-record-filters.md)) and sort. Hidden fields can't be filtered or sorted by, since that would give their values away. Returns data keyed by field key, plus an app link.
  - `get_record`: data, linked record titles, external ids.
- Hidden fields stay hidden. Expected failures (unknown type, wrong workspace) come back as tool errors, not HTTP errors.
- Tool annotations mark reads `readOnlyHint` and proposals non-destructive.

**Proposals** (tokens with `canPropose`)

- `propose_record {type, data, note}` and `propose_action {destination_id, record_id | url, note}` create an **inbox item in triage** with a `proposal` (`{kind: "record", typeId, data, issues}` or `{kind: "send", destinationId, recordId, url}`) and `source {kind: "agent", agent, tokenId}`.
  - Record data is normalized and validated up front, so triage can show the issues. Unknown fields are refused. Relation fields can't be proposed: picking record ids is the person's job.
- Proposals **skip the cascade**. Rules and the classifier never run on them, so an agent can't reach an auto-applying route. Reprocessing and moving them are refused.
- A person decides with the new triage decision `accept` (optionally with edited `data`), or `dismiss`. Accepting creates the record (firing triggers like any create) or queues the send.
  - Accepted sends are approved sends: the person just approved them.
  - Failures mark the item `failed`, and it can be accepted again.
- Proposals aren't classification decisions, so they're left out of the decision log and the learning loop.
- `list_destinations` and `list_my_proposals` let an agent find targets and check what happened to its proposals.

## Consequences

- Triage stays the single review gate for every untrusted writer: captures, rules, the classifier, and now agents.
- Token lookup by hash is the one query outside a `WorkspaceScope` (like session lookup). Everything after it is scoped.
- An agent that needs two workspaces uses two tokens (two MCP server entries). That's deliberate.

## Revisit when

Agents need to update or link existing records (a proposal kind for diffs), or OAuth-based MCP auth becomes the norm for the clients that matter.
