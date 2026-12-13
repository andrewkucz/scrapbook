# 0020 — Outbound automation: webhooks, triggers, copy as curl

Accepted

Implements the generic outbound mechanism from [use cases](../use-cases.md) ("record of type T reaches state S → call action A") and the n8n sidecar's entry point ([stack](../stack.md)), on top of [0017](0017-connectors-destinations-runs.md).

## Decision

**Webhook connectors**

- Connector kind `webhook`: a name and a URL, with one action, `webhook:<provider>:send`. It POSTs the destination mapping's output as JSON.
- Headers:
  - `content-type: application/json`;
  - `x-scrapbook-delivery: <run id>`, the idempotency key, so receivers can drop retries;
  - the account's credential.
- Accounts can use any credential type. A new type, `hmac {secret}`, signs each request:
  - `x-scrapbook-timestamp: <unix seconds>`;
  - `x-scrapbook-signature: sha256=<hex HMAC-SHA256(secret, "<timestamp>.<body>")>`.
  - Receivers recompute the signature and reject stale timestamps. n8n can also use a bearer token or an API-key header.
- Sends go through the normal run log: retries, health, and the runs page.

**Triggers** (`triggers.*`, table `triggers`)

- A trigger has a name, a type, a JSONata condition over `{record, previous, workspace}`, and a destination.
  - `record` is the shape destinations see.
  - `previous` is the data before the change, or null on create.
- **Edge-triggered:** a trigger fires when its condition _becomes_ true. That's on create, or on an update where the condition was false for the record's previous data. Edits that keep it true don't re-send; reopening and finishing again does.
- Triggers are evaluated inline after record writes: the API's `records.create`/`records.update`, and records the inbox creates.
  - Type migrations don't fire triggers: schema changes aren't events.
  - The send itself is a queued job.
- A trigger counts as approval: the owner set it up for that destination, so `require_approval` (which holds back the inbox's _automatic_ route picks) doesn't stop it.
- Copied curl commands for HMAC accounts carry the timestamp of when they were rendered; re-copy if the receiver rejects stale timestamps.
  - A broken condition or a failed send never fails the write. It's logged and skipped.
- Runs record their origin as `trigger.via = {kind: "trigger" | "inbox", id, name}`. `action_runs.trigger_id` feeds each trigger's fire count and last-fired time.
- Deleting a type or a destination deletes its triggers.

**Copy as curl** (`destinations.curl`)

- Renders the exact request a send would make for a record or URL: the mapping, the action's request building and the account's credential _shape_.
- Secret values are replaced by shell variables (`$API_KEY`, `$TOKEN`, `$USERNAME`/`$PASSWORD`, `$ACCESS_TOKEN`). HMAC signatures show as `$SIGNATURE`. The secret is never returned.
- Uses the same `buildRequest` code path as real sends, so what you copy is what would be sent.

## Not done

- No inbound webhooks: n8n and other tools call the REST API with an API key.
- No schedules ("every Monday") or time-based conditions ("due tomorrow"). Revisit with digests.
