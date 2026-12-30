# 0007 — Workspaces are the top-level boundary

Accepted

## Decision

- A **workspace** (e.g. Personal, NSFW) scopes types, records, inbox items, routes, rules, accounts, views, dashboards and AI settings. Switching workspace switches everything.
- **Account** = (workspace, provider, label, encrypted credentials). A workspace can hold several accounts per provider. Destinations and sources always name their account.
- **Isolation:** every row carries `workspace_id`, enforced **in the data-access layer only**. No Postgres RLS, no database per workspace.
- **Per-workspace settings:** AI on/off (off for NSFW), hidden from global search, optional PIN unlock.
- A workspace's `key` is fixed once created and **unique across all users**, because it names the workspace's SQL schema `ws_<key>` ([0016](0016-types-lite-implementation.md)). A derived key that's taken gets a suffix (`personal_2`).
- Cross-workspace features (moving items, global search) stay possible.
- **Data-access layer:** `WorkspaceScope` in `@scrapbook/core` is the only way to touch workspace-owned tables. It pins `workspace_id` on insert, adds it to every WHERE, and ignores attempts to change it. The `workspaces` table itself is scoped by owner, through the helpers in `core/workspaces.ts`.
- Requests pick their workspace with the `x-workspace-id` header (or the web app's `sb_ws` cookie); without it they act in the user's first workspace. A user's first workspace (Personal) is created on demand ([0014](0014-request-context.md)).

## Not built

Tracked in the [roadmap](../roadmap.md#not-built): PIN unlock and global search. "Hidden from global search" currently only affects "seen before" and agent access.

## Consequence

Every query, job and API call carries a workspace context from day one.

## Revisit when

A workspace needs separate storage, hosting or retention.
