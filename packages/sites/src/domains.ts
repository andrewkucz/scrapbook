/**
 * Domain rules for sites (ADR 0033). A site is a set of domains: each one covers itself and its
 * subdomains, the way a cookie's `Domain` attribute does. Credentials are only typed, sessions
 * only sent and hub navigation only allowed inside a site's domains.
 */

/** Lower-cased, without a leading dot or `www.`. */
export function normalizeDomain(domain: string): string {
  return domain
    .trim()
    .toLowerCase()
    .replace(/^\.+/, "")
    .replace(/^www\./, "")
    .replace(/\.+$/, "");
}

/** True when `host` is one of `domains` or a subdomain of one. */
export function hostInDomains(host: string, domains: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.+$/, "");
  return domains.some((d) => {
    const n = normalizeDomain(d);
    return n.length > 0 && (h === n || h.endsWith(`.${n}`));
  });
}

/** True when `url` is http(s) and its host is inside `domains`. */
export function urlInDomains(url: string, domains: readonly string[]): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return (u.protocol === "https:" || u.protocol === "http:") && hostInDomains(u.hostname, domains);
}

/** The domain a site starts with, from its start URL: the host without `www.`. */
export function domainFromUrl(url: string): string {
  return normalizeDomain(new URL(url).hostname);
}

const PRIVATE_V4 = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  /^0\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];

/**
 * Loopback, private, link-local and `.local` hosts. The bridge refuses to open them for the hub
 * by default, so a hub can't use it to reach the owner's home network (ADR 0032).
 */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) return true;
  if (h.endsWith(".internal") || h.endsWith(".lan") || h.endsWith(".home.arpa")) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return PRIVATE_V4.some((re) => re.test(h));
  if (h.includes(":")) {
    return h === "::1" || h === "::" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h);
  }
  return false;
}
