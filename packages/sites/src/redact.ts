/**
 * Redaction for anything the bridge or hub logs or stores about pages (ADR 0032): secret values
 * typed in a session are scrubbed from text, and sensitive headers are kept by name only.
 */

const MASK = "••••";

/** Replaces every occurrence of a secret (and its URL-encoded form) with a mask. */
export function scrubSecrets(text: string, secrets: Iterable<string>): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length < 3) continue;
    for (const form of new Set([secret, encodeURIComponent(secret)])) {
      out = out.split(form).join(MASK);
    }
  }
  return out;
}

/** Headers whose values are credentials or session state. */
export const SENSITIVE_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-csrf-token",
  "x-xsrf-token",
  "x-api-key",
  "x-auth-token",
]);

export function isSensitiveHeader(name: string): boolean {
  const n = name.toLowerCase();
  return SENSITIVE_HEADERS.has(n) || /token|secret|session|auth/.test(n);
}
