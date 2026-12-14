/**
 * Pure helpers for outbound automation (ADR 0020): webhook connectors, HMAC secrets,
 * triggers, "copy as curl" and where a run came from.
 */
import type { Run, Trigger } from "@scrapbook/contract";

import { formatAge } from "./inbox";

// ---------- Webhook connectors ----------

/** The single action a webhook connector offers. */
export function webhookActionId(provider: string): string {
  return `webhook:${provider}:send`;
}

/** Headers a webhook send carries, for the connector page's explanation. */
export const WEBHOOK_HEADERS: { name: string; help: string }[] = [
  { name: "content-type", help: "application/json" },
  {
    name: "x-scrapbook-delivery",
    help: "the run id; the same on every retry, so receivers can drop duplicates",
  },
];

// ---------- HMAC signing secrets ----------

/** The API's minimum length for an `hmac` secret. */
export const HMAC_MIN_LENGTH = 16;

export const SIGNATURE_HEADERS: { name: string; help: string }[] = [
  { name: "x-scrapbook-timestamp", help: "Unix seconds when the request was signed" },
  {
    name: "x-scrapbook-signature",
    help: 'sha256=<hex HMAC-SHA256(secret, "<timestamp>.<body>")>',
  },
];

/**
 * A random signing secret: `bytes` random bytes as lower-case hex (64 characters by default).
 * `random` defaults to the Web Crypto API; tests pass a stub.
 */
export function generateSecret(
  bytes = 32,
  random: (array: Uint8Array<ArrayBuffer>) => Uint8Array = (a) => crypto.getRandomValues(a),
): string {
  return [...random(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Why a typed secret can't be saved yet, or null when it's fine (or still empty). */
export function hmacSecretProblem(secret: string): string | null {
  if (!secret) return null;
  if (secret.length < HMAC_MIN_LENGTH) {
    return `At least ${HMAC_MIN_LENGTH} characters (${secret.length} so far).`;
  }
  return null;
}

// ---------- Triggers ----------

export type TriggersNewSearch = { typeId?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `/triggers/new?typeId=…`, as linked from a type's page. */
export function parseTriggersNewSearch(s: Record<string, unknown>): TriggersNewSearch {
  return { typeId: typeof s.typeId === "string" && UUID.test(s.typeId) ? s.typeId : undefined };
}

/** What a trigger can see, for the condition's help text. */
export const TRIGGER_CONTEXT_FIELDS: { key: string; help: string }[] = [
  {
    key: "record.data.<key>",
    help: "the record's fields by key, as they are after the change",
  },
  {
    key: "record.title",
    help: "the record's title; also record.id, record.type.key and record.relations",
  },
  {
    key: "previous",
    help: "the record's data before the change (previous.<key>); null when it was just created",
  },
  { key: "workspace", help: "the workspace's key and name" },
];

/** A starting condition for a new trigger. */
export const CONDITION_PLACEHOLDER = 'record.data.status = "done"';

/** "3 fires", "1 fire". */
export function firesLabel(trigger: Pick<Trigger, "fires">): string {
  return `${trigger.fires} ${trigger.fires === 1 ? "fire" : "fires"}`;
}

/** "never", "just now", "5 min ago", "3 d ago", then the date. */
export function lastFiredLabel(iso: string | null, now: number = Date.now()): string {
  if (!iso) return "never";
  const age = formatAge(iso, now);
  return /^\d+ (min|h|d)$/.test(age) ? `${age} ago` : age;
}

/** Triggers sorted for the list: by type, then name. */
export function sortTriggers<T extends Pick<Trigger, "name" | "typeName">>(triggers: T[]): T[] {
  return [...triggers].sort(
    (a, b) =>
      (a.typeName ?? "").localeCompare(b.typeName ?? "") ||
      a.name.localeCompare(b.name, undefined, { numeric: true }),
  );
}

// ---------- Copy as curl ----------

export type CurlResult = {
  curl: string | null;
  issues: { path: string; message: string }[];
};

/** Why there's no curl command, from the response's issues. */
export function curlProblem(result: CurlResult): string | null {
  if (result.curl !== null) return null;
  if (result.issues.length === 0) return "The request couldn't be built.";
  return result.issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join("\n");
}

/**
 * The shell variables a curl command expects (`$API_KEY`, `$SIGNATURE`, …), in order. The
 * body is single-quoted (never expanded), so it's left out.
 */
export function curlVariables(curl: string): string[] {
  const head = curl.split("--data-raw ")[0] ?? "";
  return [...new Set(head.match(/\$[A-Z][A-Z0-9_]*/g) ?? [])];
}

// ---------- Run origin ----------

export type RunOrigin =
  | { kind: "inbox"; label: string; to: "/inbox/$itemId"; params: { itemId: string } }
  | { kind: "trigger"; label: string; to: "/triggers/$triggerId"; params: { triggerId: string } }
  | { kind: "digest"; label: string; to: "/digests/$digestId"; params: { digestId: string } };

/**
 * "via inbox: <name>", "via trigger: <name>" or "Digest: <name>", linked; null for a send a
 * person started.
 */
export function runOrigin(trigger: Run["trigger"]): RunOrigin | null {
  const via = trigger.via;
  if (!via) return null;
  if (via.kind === "inbox") {
    return {
      kind: "inbox",
      label: `via inbox: ${via.name ?? "an item"}`,
      to: "/inbox/$itemId",
      params: { itemId: via.id },
    };
  }
  if (via.kind === "digest") {
    return {
      kind: "digest",
      label: `Digest: ${via.name ?? "deleted digest"}`,
      to: "/digests/$digestId",
      params: { digestId: via.id },
    };
  }
  return {
    kind: "trigger",
    label: `via trigger: ${via.name ?? "deleted trigger"}`,
    to: "/triggers/$triggerId",
    params: { triggerId: via.id },
  };
}
