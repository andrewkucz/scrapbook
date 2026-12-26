/**
 * HTTP plumbing shared by HTTP-backed providers (OpenAPI, webhooks): applying credentials,
 * sending with timeouts and retry classification, and rendering a request as curl.
 */
import { createHmac } from "node:crypto";

import { cookieHeaderFor } from "@scrapbook/sites/cookies";
import { urlInDomains } from "@scrapbook/sites/domains";

import type { ActionContext, ActionResult, Credential } from "./index";

/** A fully resolved request: what would go over the wire. */
export type HttpRequest = {
  method: string;
  url: string;
  headers: Headers;
  body: string | null;
};

const RETRYABLE_STATUS = new Set([408, 425, 429]);

export const SIGNATURE_HEADER = "x-scrapbook-signature";
const PLACEHOLDER_SECRET = "$SECRET";
export const TIMESTAMP_HEADER = "x-scrapbook-timestamp";

/**
 * HMAC-SHA256 over `<timestamp>.<body>`, hex: what `x-scrapbook-signature: sha256=…` carries.
 * Receivers recompute it with the shared secret and reject stale timestamps.
 */
export function signBody(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

/**
 * Why a credential can't go to `url`, or null when it can. Site sessions only go to their own
 * domains, so a mistyped importer or destination URL can't leak them (ADR 0033).
 */
export function credentialRefusal(credential: Credential, url: string): string | null {
  if (credential.type !== "session" || urlInDomains(url, credential.domains)) return null;
  let host = url;
  try {
    host = new URL(url).hostname;
  } catch {
    // Keep the raw value in the message.
  }
  return `This account's session is for ${credential.domains.join(", ")}; it can't be sent to ${host}`;
}

/** Adds the credential to a request in place. Throws when a session would leave its site. */
export function applyCredential(credential: Credential, request: HttpRequest): void {
  const refused = credentialRefusal(credential, request.url);
  if (refused) throw new Error(refused);
  const url = new URL(request.url);
  const { headers } = request;
  switch (credential.type) {
    case "none":
      break;
    case "apiKey":
      if (credential.in === "header") headers.set(credential.name, credential.value);
      else url.searchParams.set(credential.name, credential.value);
      break;
    case "bearer":
      headers.set("authorization", `Bearer ${credential.token}`);
      break;
    case "oauth2":
      headers.set("authorization", `Bearer ${credential.accessToken}`);
      break;
    case "basic":
      headers.set(
        "authorization",
        `Basic ${Buffer.from(`${credential.username}:${credential.password}`).toString("base64")}`,
      );
      break;
    case "hmac": {
      const timestamp = String(Math.floor(Date.now() / 1000));
      headers.set(TIMESTAMP_HEADER, timestamp);
      // A placeholder secret can't sign anything: show where the signature goes instead.
      const signature =
        credential.secret === PLACEHOLDER_SECRET
          ? "$SIGNATURE"
          : signBody(credential.secret, timestamp, request.body ?? "");
      headers.set(SIGNATURE_HEADER, `sha256=${signature}`);
      break;
    }
    case "session": {
      const cookie = credential.cookieHeader ?? cookieHeaderFor(credential.cookies, request.url);
      if (cookie) headers.set("cookie", cookie);
      for (const [name, value] of Object.entries(credential.headers)) headers.set(name, value);
      if (credential.userAgent && !headers.has("user-agent")) {
        headers.set("user-agent", credential.userAgent);
      }
      break;
    }
  }
  request.url = url.toString();
}

/**
 * Stand-ins for a credential's secret parts, for "copy as curl": the request shows where
 * the secret goes without containing it. Values are shell variables.
 */
export function placeholderCredential(credential: Credential): Credential {
  switch (credential.type) {
    case "none":
      return credential;
    case "apiKey":
      return { ...credential, value: "$API_KEY" };
    case "bearer":
      return { type: "bearer", token: "$TOKEN" };
    case "oauth2":
      return { ...credential, accessToken: "$ACCESS_TOKEN" };
    case "basic":
      return { type: "basic", username: "$USERNAME", password: "$PASSWORD" };
    case "hmac":
      return { type: "hmac", secret: PLACEHOLDER_SECRET };
    case "session":
      return {
        type: "session",
        domains: credential.domains,
        ...(credential.userAgent ? { userAgent: credential.userAgent } : {}),
        cookies: [],
        cookieHeader: "$SESSION_COOKIES",
        headers: Object.fromEntries(
          Object.keys(credential.headers).map((name) => [
            name,
            `$${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`,
          ]),
        ),
      };
  }
}

function errorMessage(status: number, statusText: string, body: unknown): string {
  let detail = "";
  if (typeof body === "object" && body !== null && !Array.isArray(body)) {
    const b = body as Record<string, unknown>;
    const m = b.message ?? b.error ?? b.detail ?? b.title;
    if (typeof m === "string") detail = m;
  } else if (typeof body === "string") {
    detail = body.slice(0, 300);
  }
  return `${status} ${detail || statusText || "Request failed"}`.trim();
}

/** Sends a request; network errors, 408/425/429 and 5xx are retryable. */
export async function sendHttp(
  request: HttpRequest,
  ctx: ActionContext,
  opts: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<ActionResult> {
  const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(opts.timeoutMs ?? 60_000)]);
  const url = new URL(request.url);
  ctx.log(`${request.method} ${url.origin}${url.pathname}`);
  let res: Response;
  try {
    res = await (opts.fetch ?? fetch)(url, {
      method: request.method,
      headers: request.headers,
      body: request.body ?? undefined,
      signal,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: `Request failed: ${msg}`, retryable: true };
  }
  const text = await res.text().catch(() => "");
  let parsed: unknown = text || null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // Keep the text.
  }
  ctx.log(`→ ${res.status}`);
  if (!res.ok) {
    return {
      ok: false,
      error: errorMessage(res.status, res.statusText, parsed),
      retryable: res.status >= 500 || RETRYABLE_STATUS.has(res.status),
      status: res.status,
    };
  }
  const id =
    typeof parsed === "object" && parsed !== null ? (parsed as { id?: unknown }).id : undefined;
  return {
    ok: true,
    output: parsed,
    ...(typeof id === "string" || typeof id === "number" ? { ref: { id: String(id) } } : {}),
  };
}

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** Double quotes so `$VAR` placeholders expand; everything else escaped. */
const shellDoubleQuote = (s: string) => `"${s.replace(/(["\\`])/g, "\\$1")}"`;

/** The request as a copy-pasteable curl command. Values containing `$` are left expandable. */
export function toCurl(request: HttpRequest): string {
  const q = (s: string) => (s.includes("$") ? shellDoubleQuote(s) : shellQuote(s));
  const lines = [`curl -X ${request.method} ${q(request.url)}`];
  request.headers.forEach((value, name) => lines.push(`  -H ${q(`${name}: ${value}`)}`));
  if (request.body !== null) lines.push(`  --data-raw ${shellQuote(request.body)}`);
  return lines.join(" \\\n");
}

/** Plain object form of a request, for JSON responses. */
export function requestJson(request: HttpRequest) {
  const headers: Record<string, string> = {};
  request.headers.forEach((value, name) => (headers[name] = value));
  return { method: request.method, url: request.url, headers, body: request.body };
}
