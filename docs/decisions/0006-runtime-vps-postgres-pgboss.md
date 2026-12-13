# 0006 — Runtime: Postgres + pg-boss on a VPS

Accepted

## Decision

- **Postgres** is the only datastore: records, metadata, jobs.
- **pg-boss** handles queues, retries, cron and singletons, running inside the web process ([0013](0013-monorepo-orpc-expo.md)). No Temporal, Inngest or Trigger.dev.
- **Deploy:** Docker Compose via **Dokploy** on Andrew's OVHcloud VPS. Containers: web (with workers) + Postgres, plus optional sidecars such as n8n.
- **LLM:** cloud only, via OpenRouter ([0010](0010-classification-first-class.md)). Anything sent leaves the box; AI is toggled per workspace and defaults to off for NSFW.
- **Email (later):** IMAP polling (`imapflow`) or a forwarding webhook (Cloudflare Email Routing).
- **Backups:** `pg_dump` covers everything.

## Revisit when

The workload outgrows pg-boss, or the VPS runs out of headroom.
