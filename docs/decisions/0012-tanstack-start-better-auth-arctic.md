# 0012 — TanStack Start; Better Auth for identity, Arctic for connected accounts

Accepted. The Arctic half (connected OAuth accounts, the callback and the refresh job) is superseded by [0038](0038-scrape-weaver.md): Scrape Weaver runs OAuth and keeps the tokens.

## Decision

- **TanStack Start** (React). Server routes host oRPC, Better Auth and the OAuth callbacks. Server functions are not used for data ([0013](0013-monorepo-orpc-expo.md)).
- **Better Auth** answers _who is using the hub_: sessions, passkey/password, API keys for scripts.
  - Mounted at `/api/auth/$`. The `tanstackStartCookies` plugin must be **last** in the plugins array.
  - Expo uses `@better-auth/expo`.
  - Pin the version (cookie and plugin details changed between 1.6 and 1.8).
  - API keys come from `@better-auth/api-key`, sent as `x-api-key` and prefixed `sb_`. A valid key yields a normal session, so every procedure sees the same context ([0014](0014-request-context.md)).
  - Its tables are prefixed `auth_` in SQL (`auth_user`, `auth_account`, …) so they never get confused with kernel tables such as `accounts`.
- **Arctic** answers _which external account an action uses_: OAuth to Google and others, stored in our `accounts` table (`workspace_id`, `provider`, `label`, encrypted tokens, scopes, expiry).
  - Callback: `/api/connect/$provider/callback`. A pg-boss job refreshes tokens.
  - Providers Arctic doesn't support use `@oslojs/oauth2`. API-key services (Recitree, VB, Todoist's personal token) go in the same table without OAuth.
  - Connectors get credentials via `CredentialResolver` ([0009](0009-connector-contract.md)).
- Use separate OAuth client IDs for login and for data access. Login asks only for `openid email`.

## Why not Better Auth for connected accounts

Linked accounts would become sign-in methods. Better Auth accounts belong to a user, not a workspace. Data scopes would also leak into login.

## Revisit when

OAuth quirks across many providers eat time. Then put Nango's self-hosted auth proxy behind `CredentialResolver`.
