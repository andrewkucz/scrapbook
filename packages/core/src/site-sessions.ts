/**
 * Site sessions (ADR 0033): a login account's signed-in browser state, sealed at rest, and how
 * it becomes a `session` credential for HTTP requests. Kept apart from `accounts.ts` so the
 * credential resolver can use it without pulling in the sign-in runner.
 */
import type { SessionCredential } from "@scrapbook/connectors";
import { schema } from "@scrapbook/db";
import { applySetCookies, cookieHeaderFor, isExpired } from "@scrapbook/sites/cookies";
import {
  type AuthDefinition,
  type SessionCheck,
  parseDefinition,
  renderHeaderTemplate,
} from "@scrapbook/sites/definition";
import { hostInDomains, normalizeDomain, urlInDomains } from "@scrapbook/sites/domains";
import type { StorageCookie, StorageState } from "@scrapbook/sites/snapshot";
import type { FetchFn } from "@scrapbook/signals";
import { and, eq } from "drizzle-orm";

import { NotFoundError, ValidationError } from "./errors";
import type { WorkspaceScope } from "./scope";
import type { SecretBox } from "./secrets";

type ConnectorRow = typeof schema.connectors.$inferSelect;
type AccountRow = typeof schema.accounts.$inferSelect;
type SessionRow = typeof schema.siteSessions.$inferSelect;

/** What a session row seals. */
export type SessionState = { storageState: StorageState; userAgent: string | null };

export type SiteConfig = { startUrl: string; domains: string[] };

export function siteConfigOf(row: ConnectorRow): SiteConfig {
  const c = row.config as Partial<SiteConfig>;
  return {
    startUrl: c.startUrl ?? "",
    domains: (c.domains ?? []).map(normalizeDomain).filter(Boolean),
  };
}

export async function requireSite(scope: WorkspaceScope, id: string): Promise<ConnectorRow> {
  const row = await scope.findById(schema.connectors, id);
  if (!row || row.kind !== "site") throw new NotFoundError("Site not found");
  return row;
}

/** The site whose provider key an account uses. */
export async function siteForProvider(
  scope: WorkspaceScope,
  provider: string,
): Promise<ConnectorRow | null> {
  const [row] = await scope.findMany(schema.connectors, {
    where: and(eq(schema.connectors.kind, "site"), eq(schema.connectors.provider, provider)),
  });
  return row ?? null;
}

/** The active sign-in definition of a site, parsed; null when there is none (or it's broken). */
export async function activeDefinition(
  scope: WorkspaceScope,
  connectorId: string,
): Promise<{ id: string; version: number; definition: AuthDefinition } | null> {
  const [row] = await scope.findMany(schema.siteAuthVersions, {
    where: and(
      eq(schema.siteAuthVersions.connectorId, connectorId),
      eq(schema.siteAuthVersions.status, "active"),
    ),
  });
  if (!row) return null;
  const parsed = parseDefinition(row.definition);
  return parsed.ok ? { id: row.id, version: row.version, definition: parsed.definition } : null;
}

export async function sessionRowFor(
  scope: WorkspaceScope,
  accountId: string,
): Promise<SessionRow | null> {
  const [row] = await scope.findMany(schema.siteSessions, {
    where: eq(schema.siteSessions.accountId, accountId),
  });
  return row ?? null;
}

function cookieValue(cookies: StorageCookie[], name: string, domains: string[]): string | null {
  const c = cookies.find(
    (x) => x.name === name && hostInDomains(x.domain.replace(/^\./, ""), domains) && !isExpired(x),
  );
  return c?.value ?? null;
}

function localStorageValue(state: StorageState, key: string, domains: string[]): string | null {
  for (const o of state.origins) {
    if (!urlInDomains(o.origin, domains)) continue;
    const item = o.localStorage.find((i) => i.name === key);
    if (item) return item.value;
  }
  return null;
}

/** The definition's session headers, filled from the session's cookies and local storage. */
export function sessionHeaders(
  def: AuthDefinition | null,
  state: SessionState,
  domains: string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of def?.headers ?? []) {
    const value = renderHeaderTemplate(h.value, {
      cookie: (name) => cookieValue(state.storageState.cookies, name, domains),
      localStorage: (key) => localStorageValue(state.storageState, key, domains),
    });
    if (value === null) {
      throw new ValidationError(
        `The session has no value for the "${h.name}" header; sign in again or fix the definition`,
      );
    }
    out[h.name] = value;
  }
  return out;
}

/**
 * The `session` credential for a login account: what `AccountCredentialResolver` returns, so
 * importers, enrichers and destinations send the site's cookies. Fails loudly when the account
 * isn't signed in, or its session expired or never passed its check.
 */
export async function sessionCredentialFor(
  scope: WorkspaceScope,
  box: SecretBox,
  account: AccountRow,
): Promise<SessionCredential> {
  const site = await siteForProvider(scope, account.provider);
  if (!site) {
    throw new ValidationError(`No site uses the key "${account.provider}" any more`);
  }
  const session = await sessionRowFor(scope, account.id);
  if (!session) {
    throw new ValidationError(`"${account.label}" isn't signed in to ${site.name} yet`);
  }
  if (session.status === "expired") {
    throw new ValidationError(
      `The ${site.name} session of "${account.label}" expired; sign in again`,
    );
  }
  if (session.status !== "authenticated") {
    throw new ValidationError(
      `The ${site.name} session of "${account.label}" didn't pass its check${
        session.checkError ? `: ${session.checkError}` : ""
      }`,
    );
  }
  const state = box.open<SessionState>(session.state);
  const { domains } = siteConfigOf(site);
  const active = await activeDefinition(scope, site.id);
  return {
    type: "session",
    domains,
    cookies: state.storageState.cookies,
    headers: sessionHeaders(active?.definition ?? null, state, domains),
    ...(state.userAgent ? { userAgent: state.userAgent } : {}),
    // Site capabilities (ADR 0035) keep what the site rotates and say when it signed them out.
    session: {
      state,
      rotate: async (cookies) => {
        const latest = await sessionRowFor(scope, account.id);
        if (!latest) return;
        const current = box.open<SessionState>(latest.state);
        await scope.update(schema.siteSessions, latest.id, {
          state: box.seal({ ...current, storageState: { ...current.storageState, cookies } }),
        });
      },
      expired: async (reason) => {
        await scope.update(schema.siteSessions, session.id, {
          status: "expired",
          checkedAt: new Date(),
          checkError: reason.slice(0, 500),
        });
      },
    },
  };
}

export type CheckOutcome = {
  outcome: "authenticated" | "expired" | "inconclusive";
  detail: string;
  url: string;
  status: number | null;
  /** The session's cookies after any rotation the site did while answering. */
  cookies: StorageCookie[];
  cookiesChanged: boolean;
};

const MAX_REDIRECTS = 5;
const MAX_BODY = 2 * 1024 * 1024;

/**
 * Checks a session over HTTP from the hub: fetches the check URL with the session (following
 * redirects inside the site), then applies the check. Redirects off the site, 401s and failed
 * assertions mean `expired`; 403, 429, 5xx and network errors are `inconclusive` (bot
 * protection and outages shouldn't throw away a good session).
 */
export async function httpSessionCheck(input: {
  check: SessionCheck;
  state: SessionState;
  domains: string[];
  headers: Record<string, string>;
  fetch?: FetchFn;
}): Promise<CheckOutcome> {
  const { check, domains } = input;
  const fetchFn = input.fetch ?? (globalThis.fetch as FetchFn);
  let cookies = input.state.storageState.cookies;
  let cookiesChanged = false;
  let url = check.url;
  const result = (
    outcome: CheckOutcome["outcome"],
    detail: string,
    status: number | null,
  ): CheckOutcome => ({ outcome, detail, url, status, cookies, cookiesChanged });

  let res: Response | null = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!urlInDomains(url, domains)) {
      return result("expired", `Redirected off the site to ${new URL(url).hostname}`, null);
    }
    const headers = new Headers({
      accept: "text/html,application/json;q=0.9,*/*;q=0.8",
      ...input.headers,
    });
    const cookie = cookieHeaderFor(cookies, url);
    if (cookie) headers.set("cookie", cookie);
    if (input.state.userAgent) headers.set("user-agent", input.state.userAgent);
    try {
      res = await fetchFn(url, {
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      return result("inconclusive", `Couldn't reach the site: ${(e as Error).message}`, null);
    }
    const applied = applySetCookies(cookies, url, res.headers.getSetCookie?.() ?? []);
    if (applied.changed) {
      cookies = applied.cookies;
      cookiesChanged = true;
    }
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      url = new URL(location, url).toString();
      continue;
    }
    break;
  }
  if (!res) return result("inconclusive", "No response", null);
  const status = res.status;
  if (status >= 300 && status < 400) return result("inconclusive", "Too many redirects", status);
  if (status === 401) return result("expired", "The site answered 401", status);
  if (status === 403 || status === 429 || status >= 500) {
    return result("inconclusive", `The site answered ${status}`, status);
  }
  if (check.status !== undefined ? status !== check.status : status < 200 || status >= 300) {
    return result("inconclusive", `Expected ${check.status ?? "2xx"}, got ${status}`, status);
  }
  const body = (await res.text().catch(() => "")).slice(0, MAX_BODY);
  const failures: string[] = [];
  for (const part of check.urlExcludes ?? []) {
    if (url.includes(part)) failures.push(`the URL contains "${part}"`);
  }
  if (check.urlIncludes && !url.includes(check.urlIncludes)) {
    failures.push(`the URL doesn't contain "${check.urlIncludes}"`);
  }
  if (check.pattern && !new RegExp(check.pattern, "i").test(body)) {
    failures.push(`the page doesn't match /${check.pattern}/`);
  }
  if (check.cookie && !cookieValue(cookies, check.cookie, domains)) {
    failures.push(`there's no "${check.cookie}" cookie`);
  }
  return failures.length
    ? result("expired", `Not signed in: ${failures.join("; ")}`, status)
    : result("authenticated", "Signed in", status);
}

/** When the check cookie expires, as a hint for the UI. */
export function expiryHint(def: AuthDefinition | null, cookies: StorageCookie[]): Date | null {
  const name = def?.check.cookie ?? def?.success.cookie;
  if (!name) return null;
  const c = cookies.find((x) => x.name === name);
  return c && c.expires > 0 ? new Date(c.expires * 1000) : null;
}
