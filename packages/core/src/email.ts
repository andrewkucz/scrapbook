/**
 * Email intake (ADR 0028). Mail arrives as raw MIME (from a Cloudflare Email Worker, or any
 * relay that can POST) and becomes inbox items. The recipient's local part is a **purpose**
 * (`save@`, `bills@`, `<purpose>+<workspace key>@`) that rules can route on as
 * `source.purpose`; nothing about any purpose is hard-coded except which ones split links.
 */
import type { InboxItem } from "@scrapbook/contract";
import { type Database, schema } from "@scrapbook/db";
import { normalizeCapturedUrl } from "@scrapbook/signals";
import PostalMime from "postal-mime";
import { and, eq, sql } from "drizzle-orm";

import { type InboxDeps, captureInboxItem, getInboxItem } from "./inbox";
import { WorkspaceScope } from "./scope";
import { type Workspace, listWorkspaces, resolveWorkspace } from "./workspaces";

export type ParsedEmail = {
  messageId: string | null;
  from: string | null;
  fromName: string | null;
  to: string[];
  subject: string | null;
  text: string;
  links: string[];
  attachments: number;
};

export type Recipient = { address: string; purpose: string; workspaceKey: string | null };

/** `bills+home@x.y` → purpose `bills`, workspace `home`. */
export function parseRecipient(address: string): Recipient {
  const clean = address
    .trim()
    .toLowerCase()
    .replace(/^.*<|>.*$/g, "");
  const local = clean.split("@")[0] ?? "";
  const [purpose, ...rest] = local.split("+");
  return {
    address: clean,
    purpose: purpose || "inbox",
    workspaceKey: rest.length ? rest.join("+") || null : null,
  };
}

const SKIP_LINK =
  /unsubscribe|optout|opt-out|email-preferences|manage[-_]?(subscription|preferences)|list-manage\.com\/(unsubscribe|profile)|\/(track|open|pixel)(\/|\?|$)|schemas\.(xmlsoap|microsoft)|w3\.org\//i;
const IMAGE = /\.(png|jpe?g|gif|webp|svg|ico)(\?|$)/i;

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
}

/** Links in reading order (HTML hrefs first, then bare URLs in the text), de-duplicated. */
export function extractLinks(text: string, html: string | null): string[] {
  const found: string[] = [];
  if (html) {
    for (const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi)) {
      found.push(m[1]!.replace(/&amp;/g, "&"));
    }
  }
  for (const m of text.matchAll(/https?:\/\/[^\s<>"'()]+/gi)) {
    found.push(m[0].replace(/[.,;:!?)\]}>]+$/, ""));
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of found) {
    if (!/^https?:\/\//i.test(raw) || SKIP_LINK.test(raw) || IMAGE.test(raw)) continue;
    const key = normalizeCapturedUrl(raw);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(raw);
  }
  return out;
}

export async function parseEmail(raw: string | ArrayBuffer | Uint8Array): Promise<ParsedEmail> {
  const email = await PostalMime.parse(raw);
  const html = email.html ?? null;
  const text = (email.text?.trim() || (html ? htmlToText(html) : "")).slice(0, 50_000);
  return {
    messageId: email.messageId?.trim() || null,
    from: email.from?.address?.toLowerCase() ?? null,
    fromName: email.from?.name || null,
    to: [...(email.to ?? []), ...(email.cc ?? [])]
      .map((a) => a.address?.toLowerCase())
      .filter((a): a is string => !!a),
    subject: email.subject?.trim() || null,
    text,
    links: extractLinks(text, html),
    attachments: email.attachments?.length ?? 0,
  };
}

/** `a@b.c` matches exactly; `*@b.c` matches the domain. */
export function senderAllowed(from: string | null, allowed: string[] | undefined): boolean {
  if (!allowed?.length) return true;
  if (!from) return false;
  const addr = from.toLowerCase();
  return allowed.some((p) => {
    const pat = p.trim().toLowerCase();
    return pat.startsWith("*@") ? addr.endsWith(pat.slice(1)) : addr === pat;
  });
}

export type EmailCaptureResult = {
  accepted: boolean;
  reason: string | null;
  purpose: string;
  items: InboxItem[];
};

const MAX_LINK_ITEMS = 50;

/**
 * Captures one email. Purposes in `emailSplitPurposes` (default `save`) give one item per
 * link; any other purpose gives one item with the subject and body as text, and a url only
 * when the body has exactly one link. Re-sending the same Message-ID returns what the first
 * delivery created, so relay retries are harmless.
 */
export async function captureEmail(
  scope: WorkspaceScope,
  email: ParsedEmail,
  recipient: Recipient,
  settings: { emailSplitPurposes?: string[]; emailAllowedSenders?: string[] },
  deps: InboxDeps,
): Promise<EmailCaptureResult> {
  const purpose = recipient.purpose;
  if (!senderAllowed(email.from, settings.emailAllowedSenders)) {
    return {
      accepted: false,
      reason: `Sender ${email.from ?? "(none)"} isn't allowed`,
      purpose,
      items: [],
    };
  }
  if (email.messageId) {
    const earlier = await scope.findMany(schema.inboxItems, {
      where: and(
        sql`${schema.inboxItems.source}->>'kind' = 'email'`,
        eq(sql`${schema.inboxItems.source}->>'messageId'`, email.messageId),
      ),
    });
    if (earlier.length) {
      return {
        accepted: true,
        reason: "Already received",
        purpose,
        items: await Promise.all(earlier.map((r) => getInboxItem(scope, r.id))),
      };
    }
  }
  const source = {
    kind: "email",
    purpose,
    to: recipient.address,
    from: email.from,
    fromName: email.fromName,
    subject: email.subject,
    messageId: email.messageId,
    attachments: email.attachments,
  };
  const split = (settings.emailSplitPurposes ?? ["save"]).map((p) => p.toLowerCase());
  const items: InboxItem[] = [];
  if (split.includes(purpose) && email.links.length) {
    for (const url of email.links.slice(0, MAX_LINK_ITEMS)) {
      items.push(
        await captureInboxItem(
          scope,
          { url, text: email.subject, source, urlFromText: false },
          deps,
        ),
      );
    }
  } else {
    const body = [email.subject, email.text].filter(Boolean).join("\n\n").slice(0, 20_000);
    items.push(
      await captureInboxItem(
        scope,
        {
          url: email.links.length === 1 ? email.links[0] : null,
          text: body || "(empty email)",
          source: { ...source, links: email.links.slice(0, MAX_LINK_ITEMS) },
          urlFromText: false,
        },
        deps,
      ),
    );
  }
  return { accepted: true, reason: null, purpose, items };
}

/**
 * Entry point for the inbound-mail endpoint: parses the message, picks the workspace (the
 * `+key` in the address, else the requested or default workspace of the caller) and
 * captures it. `to` is the envelope recipient when the relay knows it.
 */
export async function receiveEmail(
  db: Database,
  ownerId: string,
  input: { raw: string; to?: string | null },
  deps: InboxDeps,
  requestedWorkspaceId?: string | null,
): Promise<EmailCaptureResult & { workspaceId: string | null }> {
  const email = await parseEmail(input.raw);
  const to = input.to?.trim() || email.to[0] || "inbox@unknown";
  const recipient = parseRecipient(to);
  let resolved: { workspace: Workspace; scope: WorkspaceScope } | null;
  if (recipient.workspaceKey) {
    const ws = (await listWorkspaces(db, ownerId)).find((w) => w.key === recipient.workspaceKey);
    resolved = ws ? { workspace: ws, scope: new WorkspaceScope(db, ws.id) } : null;
  } else {
    resolved = await resolveWorkspace(db, ownerId, requestedWorkspaceId);
  }
  if (!resolved) {
    return {
      accepted: false,
      reason: `No workspace "${recipient.workspaceKey ?? requestedWorkspaceId}"`,
      purpose: recipient.purpose,
      items: [],
      workspaceId: null,
    };
  }
  const result = await captureEmail(
    resolved.scope,
    email,
    recipient,
    resolved.workspace.settings,
    deps,
  );
  return { ...result, workspaceId: resolved.workspace.id };
}
