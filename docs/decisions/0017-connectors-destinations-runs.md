# 0017 — Connectors, destinations and runs as built

Accepted. The **OAuth** part of Accounts and credentials is superseded by [0038](0038-scrape-weaver.md): the OAuth app and tokens live in Scrape Weaver.

Implements [0009](0009-connector-contract.md) and the account half of [0012](0012-tanstack-start-better-auth-arctic.md) for Phase 2.

## Decision

**Connectors**

- A `connectors` row is one connector instance per workspace: `provider` (a key like `recitree`), `kind` (`openapi` for now), `config` (`specUrl`, `baseUrl`, `oauth`) and the **cached spec**.
  - The spec is fetched once on create and on explicit reload. A failed reload keeps the cached spec and sets `spec_error`, so sends keep working while the spec's host is down.
  - Only JSON specs are supported, not YAML.
- Action ids are `openapi:<provider>:<operationId>`.
  - An action's input is **one flat object**: path, query and header parameters plus the JSON body's properties. When names collide, or the body isn't an object, the body goes under `body` instead.
  - Effects: GET/HEAD are `read`, DELETE is `destructive`, everything else is `write`.
  - Local `$ref`s are resolved; cycles become `{}`.
- The base URL is the override if set, else the spec's first server. A relative server URL resolves against the spec URL.
- Health is computed from `action_runs` over the last 7 days, per provider:
  - `failing`: the latest finished run failed;
  - `degraded`: some failures;
  - `ok`: only successes;
  - `idle`: no runs.

**Accounts and credentials**

- `accounts.credentials` holds the `Credential` JSON sealed with AES-256-GCM (`SECRETS_MASTER_KEY`, format `v1.<iv>.<tag>.<data>`). The API returns only a masked `hint`.
- `AccountCredentialResolver` is the only reader. It refuses accounts from another workspace, and accounts whose provider doesn't match the action's.
- **OAuth** uses Arctic's generic `OAuth2Client` with PKCE, so any provider with an authorization-code flow works without provider-specific code:
  - The OAuth app (client id, sealed client secret, endpoints, scopes) is configured on the connector. Endpoints and scopes default to the spec's `oauth2` security scheme.
  - The flow's state travels **sealed in the `state` parameter**: workspace, connector, user, PKCE verifier and expiry. No cookie or server-side session is needed, and the callback checks the state belongs to the signed-in user.
  - Callback: `/api/connect/$provider/callback`. It stores an `oauth2` account and lands on the connector page in the flow's workspace.
  - Tokens refresh when used (if less than 2 minutes remain) and through the `accounts.refresh` cron (every 10 minutes, for tokens expiring within 15).
  - The client secret lives in connector config, sealed. It's an app credential, not an account credential, and actions never see it.

**Destinations**

- A destination is an action id, an optional account, a JSONata `mapping`, an optional `result_map`, an optional `type_id` (which records offer it) and `require_approval`. `require_approval` is stored for Phase 3's automatic sends; manual sends from the UI count as approved.
- The mapping's input is `{url, record, workspace}`:
  - `url` is the sent URL, or the record's first URL field.
  - `record` has `id`, `title`, `type`, `data` and `relations`.
- Expressions are compiled on save. `destinations.preview` evaluates a draft mapping against a record or URL and validates the result against the action's input schema without calling anything.
- The created item's ref comes from `result_map` (`{output, input, record, url}` → `{id, url}`), defaulting to `output.id`. For record sends it's stored in `external_refs` with `origin = 'action'`, so the record links to it. Field-derived refs (`origin = 'field'`) are rewritten on record edits; action refs are kept.

**Runs (the job log)**

- Every send inserts an `action_runs` row and queues `destinations.send` with `{workspaceId, runId}`.
- Statuses: `queued` → `running` → `succeeded` / `failed`, with `retrying` between attempts.
- Each attempt appends to the run's `log`. The idempotency key passed to the action is the run id, which stays stable across retries and manual retries.
- Retries:
  - Network errors, 408, 425, 429 and 5xx are retryable. pg-boss retries them 3 times with exponential backoff from 30 s, so 4 attempts in all.
  - Other 4xx errors, mapping errors, input that doesn't match the schema, and missing accounts fail immediately.
  - `runs.retry` re-queues a failed run with a fresh set of attempts.
- Deleting a destination keeps its runs, which then have no destination. A destination with runs in progress can't be deleted.

## Why

A flat input keeps mappings short (`{"url": url}`). Caching the spec makes sends independent of the spec host. A sealed `state` avoids cookie plumbing across the TanStack/oRPC boundary and binds the flow to one user. Computing health from runs needs no extra bookkeeping.

## Revisit when

- Specs need YAML or external `$ref`s.
- Several connectors want to share one OAuth app.
- Approval queues arrive (Phase 3) and need their own run state.
