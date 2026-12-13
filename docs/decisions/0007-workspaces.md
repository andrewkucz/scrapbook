# 0007 — Workspaces are the top-level boundary

Accepted

## Decision

- A **workspace** (e.g. Personal, NSFW) scopes types, records, inbox items, routes, rules, accounts, views, dashboards and AI settings. Switching workspace switches everything.
- **Account** = (workspace, provider, label, encrypted credentials). A workspace can hold several accounts per provider. Destinations and sources always name their account.
- **Isolation:** every row carries `workspace_id`, enforced **in the data-access layer only**. No Postgres RLS, no database per workspace.
- **Per-workspace settings:** AI on/off (off for NSFW), hidden from global search, optional PIN unlock.
- Cross-workspace features (moving items, global search) stay possible.

## Consequence

Every query, job and API call carries a workspace context from day one.

## Revisit when

A workspace needs separate storage, hosting or retention.
