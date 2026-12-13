# 0014 — Request context: who is calling and in which workspace

Accepted

## Decision

Every API call (oRPC over `/api/rpc`, REST over `/api/v1`, and SSR calls made in-process) builds the same context:

1. **Caller.** Better Auth resolves a session from the session cookie (web), the forwarded cookie (Expo), or an `x-api-key` header (scripts, curl, n8n, Shortcuts). API keys produce a normal session, so procedures never branch on how the caller authenticated. A bad or expired key is treated as anonymous and gets `401`.
2. **Workspace.** Procedures that touch workspace data use the `scoped` middleware. It reads the `x-workspace-id` header; if there's no header, it reads the `sb_ws` cookie, which the web app's workspace switcher sets. A header naming a workspace the caller doesn't own is a `404`. A stale or foreign cookie falls back silently. Without either, the caller's first workspace is used. It puts the `workspace` and a `WorkspaceScope` on the context. A user with no workspace gets **Personal** created on first use.
3. **Errors.** Domain errors from `@scrapbook/core` map to `NOT_FOUND` (404), `CONFLICT` (409) and `BAD_REQUEST` (400, with `data.issues: [{field, message}]` for validation).
4. **Services.** `db` and `jobs` are injected into the context rather than imported by handlers, so tests run the real router against a test database.

The contract lives in `packages/contract`; procedures are tagged and routed for OpenAPI, so every procedure is also a REST endpoint documented at `/api/v1/docs`.

## Why

One context shape for all transports keeps workspace scoping in one place ([0007](0007-workspaces.md)). A header (rather than a path segment) keeps REST paths stable and lets clients switch workspaces without rebuilding URLs.

## Revisit when

API keys need workspace-scoped permissions (e.g. a key that can only see one workspace, as planned for MCP tokens in [0008](0008-agent-positioning-system-of-record.md)).
