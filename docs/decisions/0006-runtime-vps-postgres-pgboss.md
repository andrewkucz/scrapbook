# 0006 — Runtime: Postgres + pg-boss on a VPS

Accepted

## Decision

- **Postgres** is the only datastore: records, metadata, jobs.
- **pg-boss** handles queues, retries, cron and singletons, running inside the web process ([0013](0013-monorepo-orpc-expo.md)). No Temporal, Inngest or Trigger.dev.
  - A Nitro plugin boots the process: apply kernel migrations, then start pg-boss workers and cron. Requests wait for boot.
  - Jobs are declared with `defineJob` in `@scrapbook/core` and carry the `workspaceId` they act for; workers build a `WorkspaceScope` from it.
  - A `system.heartbeat` cron (every minute) proves the scheduler is alive; `/api/v1/health` reports its last run.
- **Deploy:** Docker Compose via **Dokploy** on Andrew's OVHcloud VPS. Containers: web (with workers) + Postgres, plus optional sidecars such as n8n.
- **LLM:** cloud only, via OpenRouter ([0010](0010-classification-first-class.md)). Anything sent leaves the box; AI is toggled per workspace and defaults to off for NSFW.
- **Email (later):** IMAP polling (`imapflow`) or a forwarding webhook (Cloudflare Email Routing).
- **Backups:** `pg_dump` covers everything.

## Revisit when

The workload outgrows pg-boss, or the VPS runs out of headroom.
