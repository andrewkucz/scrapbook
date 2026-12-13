# 0008 — The hub is a system of record that agents can use

Accepted

## Decision

Agents are optional clients over MCP or the API. Staged:

1. **MVP:** no agent surface. The typed API exists anyway.
2. **Read-only MCP server** generated from type schemas (`list_types`, `search_records`, `get_record`). Scoped per workspace with separate tokens. NSFW stays hidden unless explicitly enabled.
3. **Proposal-only writes:** `propose_record` / `propose_action` land in **triage**. Nothing an agent sends executes directly.

Triage is the single review gate for every untrusted writer: captures, email, scrapes, agents.

## Why

Personal-agent tools keep memory as unstructured text and don't provide a typed store you own. The agent layer is also the least stable part of the ecosystem, so the hub's value should not depend on any one agent.
