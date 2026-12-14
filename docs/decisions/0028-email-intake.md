# 0028 — Email intake through a relay webhook; digests through destinations

Accepted

Implements "Email intake (purpose addresses like `bills@` and `save@`), digests" from the roadmap, using the webhook option in [stack](../stack.md) ("Cloudflare Email Routing → webhook") and `postal-mime` for parsing.

## Decision

- **One endpoint:** `inbox.email` (`POST /api/v1/inbox/email`) takes `{raw, to?}`:
  - `raw` is the message as MIME text;
  - `to` is the envelope recipient, defaulting to the first To/Cc address.

  It authenticates like every other call (an API key in `x-api-key`). The server never connects to a mailbox. A relay (a Cloudflare Email Worker, or anything that can POST) pushes mail to it, which keeps mail credentials out of the app. There is no IMAP poller.

- **The recipient picks the purpose and the workspace.** In `<purpose>[+<workspace key>]@<any domain>`:
  - **The purpose** becomes `source.purpose` on the inbox item. Rules route on it like any other source field (e.g. `source.purpose = "bills"`), next to `source.from`, `source.subject` and `text`. No purpose has built-in behaviour except link splitting, below.
  - **`+key`** picks the caller's workspace with that key. Without it, the `x-workspace-id` header or the default workspace is used.
- **Splitting:**
  - Purposes listed in the workspace's `emailSplitPurposes` (default `["save"]`) turn each link into its own inbox item. The subject is the text, and the limit is 50 links.
  - Any other purpose gives **one** item: the subject and body as `text`, the links in `source.links`, and a `url` only when the body has exactly one link. So a statement email can become a record through a route's `recordMap` over `item.text`, and a single-link notice still gets signals for its page.
- **Link extraction:** HTML `href`s first, then bare URLs in the text. Links are de-duplicated by the normalized URL. Images, `mailto:`/`tel:`, unsubscribe and preference links, and tracking pixels are dropped.
- **Safety:**
  - **Allowed senders:** the workspace's `emailAllowedSenders` (`a@b.c` or `*@b.c`; empty means anyone) drops other senders with `accepted: false` and a reason. It never errors, so relays don't retry.
  - **Re-delivery is idempotent:** a `Message-ID` already captured returns the items from the first delivery.
  - **Attachments** are counted (`source.attachments`), not stored.
- **Captures behave as usual:** each item goes through the normal capture path (dedupe, signals, rules, the classifier with AI on, triage), and capture never fails on content.

A minimal Cloudflare Email Worker (store the API key as a worker secret):

```js
export default {
  async email(message, env) {
    const raw = await new Response(message.raw).text();
    const res = await fetch("https://scrapbook.akucz.com/api/v1/inbox/email", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": env.SCRAPBOOK_API_KEY },
      body: JSON.stringify({ raw, to: message.to }),
    });
    if (!res.ok) message.setReject(`Scrapbook answered ${res.status}`);
  },
};
```

**Digests** (`digests.*`, table `digests`, hourly cron `digests.due`). A digest is some dashboard tiles ([0025](0025-dashboard-tiles-and-trait-diffs.md)) rendered on a schedule and **sent through a destination**, as a normal run with retries and a log.

- **Delivery:** a webhook such as ntfy or a chat incoming-hook, or an OpenAPI action such as creating a to-do. There is no built-in mail sender, so no SMTP credentials and no extra library.
- **Settings:**
  - `tileIds`, in order; empty means every tile;
  - `schedule`: `daily`, or `weekly` with a `weekday`;
  - `hour`, local to the digest's `timeZone`;
  - `skipEmpty`, default on;
  - `enabled`.
- **Mapping input:** the destination's mapping sees `digest`:
  - `name`;
  - `date`, local;
  - `text`, Markdown with a heading per tile and a bullet per record;
  - `empty`;
  - `tiles`, the rendered JSON.

  Most mappings are `{"title": digest.name, "body": digest.text}`.

- **Schedule:** a digest is due in the hour that matches its local hour (and weekday) if it hasn't been sent in the last 20 hours. An empty digest with `skipEmpty` still counts as sent for that period, so it isn't retried every hour. `digests.send` sends at once, even when empty, and `digests.preview` shows the payload and the mapped action input.
- **Runs:** they show `trigger.kind = "digest"` and `via = {kind: "digest", id, name}`.

## Why

- Sending digests through destinations reuses accounts, mappings, retries and the run log, and covers "email or a to-do app" without the hub growing its own delivery channels.
- A push webhook needs no long-lived mailbox connection or stored mail password, and it works with any relay. Purposes as plain source data keep the routing logic in rules, where every other source's routing lives.

## Revisit when

- Mail must be pulled from an existing mailbox (no forwarding possible): add an `imapflow` poller job that feeds the same `captureEmail`.
- Attachments matter (PDF bills): store them and link them to the item.
