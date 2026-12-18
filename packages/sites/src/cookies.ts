/**
 * A small cookie jar over Playwright's storage-state cookies (RFC 6265 matching): which cookies
 * a request URL gets, and how `Set-Cookie` answers update the stored ones. Sessions use it so a
 * cookie only ever goes to the hosts and paths it was set for, and rotated cookies are kept.
 */
import type { StorageCookie } from "./snapshot";

const isLocal = (host: string) => host === "localhost" || host.endsWith(".localhost");

function domainMatches(cookieDomain: string, host: string): boolean {
  const h = host.toLowerCase();
  if (cookieDomain.startsWith(".")) {
    const d = cookieDomain.slice(1).toLowerCase();
    return h === d || h.endsWith(`.${d}`);
  }
  return h === cookieDomain.toLowerCase();
}

function pathMatches(cookiePath: string, requestPath: string): boolean {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith("/") || requestPath[cookiePath.length] === "/";
}

export function isExpired(cookie: StorageCookie, now = Date.now()): boolean {
  return cookie.expires !== -1 && cookie.expires * 1000 <= now;
}

/** The cookies a request to `url` carries, most specific path first. */
export function cookiesFor(
  cookies: StorageCookie[],
  url: string,
  now = Date.now(),
): StorageCookie[] {
  const u = new URL(url);
  const secureOk = u.protocol === "https:" || isLocal(u.hostname);
  return cookies
    .filter(
      (c) =>
        domainMatches(c.domain, u.hostname) &&
        pathMatches(c.path || "/", u.pathname || "/") &&
        (!c.secure || secureOk) &&
        !isExpired(c, now),
    )
    .toSorted((a, b) => b.path.length - a.path.length);
}

/** The `Cookie` header for `url`, or null when no cookie applies. */
export function cookieHeaderFor(
  cookies: StorageCookie[],
  url: string,
  now = Date.now(),
): string | null {
  const list = cookiesFor(cookies, url, now);
  return list.length ? list.map((c) => `${c.name}=${c.value}`).join("; ") : null;
}

function defaultPath(pathname: string): string {
  if (!pathname.startsWith("/")) return "/";
  const idx = pathname.lastIndexOf("/");
  return idx <= 0 ? "/" : pathname.slice(0, idx);
}

/** Parses one `Set-Cookie` value as set by a response from `url`; null when it must be ignored. */
export function parseSetCookie(
  header: string,
  url: string,
  now = Date.now(),
): StorageCookie | null {
  const u = new URL(url);
  const [pair, ...attrs] = header.split(";");
  const eq = pair?.indexOf("=") ?? -1;
  if (!pair || eq <= 0) return null;
  const cookie: StorageCookie = {
    name: pair.slice(0, eq).trim(),
    value: pair.slice(eq + 1).trim(),
    domain: u.hostname,
    path: defaultPath(u.pathname),
    expires: -1,
    httpOnly: false,
    secure: false,
    sameSite: "Lax",
  };
  let maxAge: number | null = null;
  for (const attr of attrs) {
    const i = attr.indexOf("=");
    const key = (i < 0 ? attr : attr.slice(0, i)).trim().toLowerCase();
    const value = i < 0 ? "" : attr.slice(i + 1).trim();
    if (key === "domain" && value) {
      const d = value.replace(/^\./, "").toLowerCase();
      // A response may only set cookies for its own host or a parent domain.
      if (!domainMatches(`.${d}`, u.hostname)) return null;
      cookie.domain = `.${d}`;
    } else if (key === "path" && value.startsWith("/")) cookie.path = value;
    else if (key === "expires") {
      const t = Date.parse(value);
      if (!Number.isNaN(t)) cookie.expires = Math.floor(t / 1000);
    } else if (key === "max-age") {
      const n = Number(value);
      if (Number.isFinite(n)) maxAge = n;
    } else if (key === "secure") cookie.secure = true;
    else if (key === "httponly") cookie.httpOnly = true;
    else if (key === "samesite") {
      const v = value.toLowerCase();
      cookie.sameSite = v === "strict" ? "Strict" : v === "none" ? "None" : "Lax";
    }
  }
  if (maxAge !== null) cookie.expires = maxAge <= 0 ? 0 : Math.floor(now / 1000 + maxAge);
  return cookie;
}

/**
 * Applies `Set-Cookie` answers to a cookie list: replaces cookies with the same name, domain and
 * path, and drops ones set to expire. Returns a new list and whether anything changed.
 */
export function applySetCookies(
  cookies: StorageCookie[],
  url: string,
  setCookies: string[],
  now = Date.now(),
): { cookies: StorageCookie[]; changed: boolean } {
  let next = cookies;
  let changed = false;
  for (const header of setCookies) {
    const c = parseSetCookie(header, url, now);
    if (!c) continue;
    const same = (x: StorageCookie) =>
      x.name === c.name &&
      x.domain.replace(/^\./, "") === c.domain.replace(/^\./, "") &&
      x.path === c.path;
    const existing = next.find(same);
    if (existing && existing.value === c.value && existing.expires === c.expires) continue;
    next = next.filter((x) => !same(x));
    if (!isExpired(c, now)) next = [...next, c];
    changed = true;
  }
  return { cookies: next, changed };
}
