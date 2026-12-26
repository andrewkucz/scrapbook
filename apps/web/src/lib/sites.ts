/**
 * Pure helpers for the sites and bridge pages (ADR 0032, 0033). Client code imports
 * `@scrapbook/sites` by subpath only: its TOTP module needs Node.
 */
import type { SiteRun, SiteSession } from "@scrapbook/contract";
import { describeStep, parseDefinition } from "@scrapbook/sites/definition";

import type { BadgeTone } from "./integrations";

const ACTIVE = new Set(["queued", "running", "waiting"]);

/** A run that's still going: its page keeps polling. */
export function isActiveRun(status: string): boolean {
  return ACTIVE.has(status);
}

export function runTone(status: SiteRun["status"]): BadgeTone {
  switch (status) {
    case "succeeded":
      return "default";
    case "failed":
      return "destructive";
    case "waiting":
      return "outline";
    default:
      return "secondary";
  }
}

export function sessionTone(status: SiteSession["status"] | null): BadgeTone {
  switch (status) {
    case "authenticated":
      return "default";
    case "error":
      return "destructive";
    case "expired":
      return "outline";
    default:
      return "secondary";
  }
}

export const SESSION_LABEL: Record<SiteSession["status"], string> = {
  authenticated: "Signed in",
  expired: "Expired",
  error: "Check failed",
};

export const VERSION_SOURCE_LABEL: Record<string, string> = {
  manual: "Written",
  detected: "Detected",
  ai: "AI",
  import: "Imported",
};

/** The bridge is published to npm as `scrapbridge` (apps/bridge), so it runs without a checkout. */
export const BRIDGE_RUN = "npx scrapbridge@latest";

/**
 * The terminal commands for a bridge with this hub. The first run names the hub and asks for a
 * token; later runs use what it saved. `pair` always asks, so it's the one for a new token.
 */
export function bridgeCommands(origin: string): { first: string; start: string; pair: string } {
  return {
    first: `${BRIDGE_RUN} --hub ${origin}`,
    start: BRIDGE_RUN,
    pair: `${BRIDGE_RUN} pair --hub ${origin}`,
  };
}

/** A definition's steps as sentences, or null when it isn't valid. */
export function definitionSummary(definition: unknown): {
  strategy: string;
  loginUrl: string;
  steps: string[];
  credentialDomains: string[];
  check: string;
} | null {
  const parsed = parseDefinition(definition);
  if (!parsed.ok) return null;
  const def = parsed.definition;
  return {
    strategy: def.strategy === "manual" ? "You sign in by hand" : "Fills the form",
    loginUrl: def.loginUrl,
    steps: def.steps.map(describeStep),
    credentialDomains: def.credentialDomains ?? [],
    check: `${def.check.mode === "http" ? "Fetches" : "Opens"} ${def.check.url}`,
  };
}

/** Credential domains outside the site: shown as a warning before anyone tests the definition. */
export function foreignCredentialDomains(
  credentialDomains: string[],
  siteDomains: string[],
): string[] {
  const inSite = (d: string) => siteDomains.some((s) => d === s || d.endsWith(`.${s}`));
  return credentialDomains.filter((d) => !inSite(d.toLowerCase().replace(/^www\./, "")));
}

/** "a.test, b.test" → ["a.test", "b.test"]. */
export function parseDomains(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\s,]+/)
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

/** A starter definition for the editor. */
export function exampleDefinition(startUrl: string): string {
  let origin = "https://example.com";
  try {
    origin = new URL(startUrl).origin;
  } catch {
    // Keep the example origin.
  }
  return JSON.stringify(
    {
      version: 1,
      strategy: "form",
      loginUrl: `${origin}/login`,
      steps: [
        { op: "fill", target: { label: "Email" }, credential: "username" },
        { op: "fill", target: { label: "Password" }, credential: "password" },
        { op: "click", target: { role: "button", name: "Sign in" } },
      ],
      success: { urlExcludes: ["/login"] },
      check: { mode: "http", url: startUrl || `${origin}/`, pattern: "log\\s?out|sign\\s?out" },
    },
    null,
    2,
  );
}

/** A starter capability for the editor: a JSON search request. */
export function exampleCapability(startUrl: string): string {
  let origin = "https://example.com";
  try {
    origin = new URL(startUrl).origin;
  } catch {
    // Keep the example origin.
  }
  return JSON.stringify(
    {
      version: 1,
      key: "items.search",
      name: "Search",
      description: "Searches the site and returns the results",
      effect: "read",
      input: {
        type: "object",
        properties: { query: { type: "string" }, page: { type: "integer", default: 1 } },
        required: ["query"],
      },
      output: {
        type: "array",
        items: { type: "object", properties: { id: {}, title: { type: "string" } } },
      },
      execution: {
        kind: "http",
        request: {
          method: "GET",
          url: `${origin}/api/search`,
          query: { q: "{{input.query}}", page: "{{input.page}}" },
          headers: { accept: "application/json" },
        },
        response: { status: [200], output: "body.results" },
      },
    },
    null,
    2,
  );
}
