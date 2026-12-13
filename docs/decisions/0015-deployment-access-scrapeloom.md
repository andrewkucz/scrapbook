# 0015 — Deployment, access and ScrapeLoom

Accepted

## Decision

- **Production URL:** `https://scrapbook.akucz.com` (Dokploy). It is `BETTER_AUTH_URL` for the web container and `EXPO_PUBLIC_API_URL` for release builds of the iOS app.
- **iOS bundle id:** `com.akucz.scrapbook`.
- **Sign-up is invite-only.** `SIGNUP_ALLOWED_EMAILS` lists who may create an account: comma-separated emails or `*@domain` patterns. Empty means nobody, so existing users can still sign in. A Better Auth `user.create.before` hook enforces it, so it covers every sign-up path (email/password now, OAuth later).
- **ScrapeLoom** (`@scrapeloom/core`, source at `../scrapeloom`) is consumed from a local `link:` to that repo while scrapbook needs library changes. Changes are made and committed in the ScrapeLoom repo. Once a version with those changes is published to npm, the dependency is pinned to that version. A `link:` outside this repo can't resolve inside the Docker build, so pin to a published version before deploying.

## Revisit when

A second person needs an account with different access (that's a permissions question, not an allowlist one).
