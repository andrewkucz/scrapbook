/**
 * URL capture helpers: find the URL in shared text, normalize it for dedupe and sending,
 * and resolve short links. Pure except `resolveShortLink`, which takes an injectable fetch.
 */
import normalizeUrl from "normalize-url";

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/** Query parameters that only track the share, never identify the page. */
const TRACKING_PARAMS: (string | RegExp)[] = [
  /^utm_\w+$/i,
  /^mc_[ce]id$/i,
  "fbclid",
  "gclid",
  "gclsrc",
  "dclid",
  "msclkid",
  "twclid",
  "igshid",
  "igsh",
  "si",
  "ref_src",
  "ref_url",
  "_hsenc",
  "_hsmi",
  "mkt_tok",
  "yclid",
  "wickedid",
  "oly_anon_id",
  "oly_enc_id",
  "vero_id",
  "spm",
];

/**
 * Hosts whose share links carry extra tracking. `all` drops the whole query string
 * (the path identifies the page); a list drops just those parameters.
 */
const HOST_PARAMS: { host: RegExp; remove: "all" | string[] }[] = [
  { host: /(^|\.)tiktok\.com$/, remove: "all" },
  { host: /(^|\.)instagram\.com$/, remove: "all" },
  { host: /(^|\.)(twitter|x)\.com$/, remove: ["s", "t"] },
  { host: /(^|\.)threads\.net$/, remove: ["xmt", "slof"] },
  { host: /(^|\.)reddit\.com$/, remove: ["share_id", "rdt", "context"] },
  { host: /(^|\.)(youtube\.com|youtu\.be)$/, remove: ["feature", "pp", "ab_channel"] },
  { host: /(^|\.)spotify\.com$/, remove: ["context", "nd"] },
  {
    host: /(^|\.)imdb\.com$/,
    remove: ["ref_", "pf_rd_m", "pf_rd_p", "pf_rd_r", "pf_rd_s", "pf_rd_t", "pf_rd_i"],
  },
  { host: /(^|\.)goodreads\.com$/, remove: ["from_search", "qid", "rank", "ac", "from_srp"] },
  {
    host: /(^|\.)amazon\.[a-z.]+$/,
    remove: [
      "ref",
      "ref_",
      "pd_rd_w",
      "pd_rd_r",
      "pd_rd_wg",
      "pf_rd_p",
      "pf_rd_r",
      "psc",
      "content-id",
      "th",
      "linkCode",
      "tag",
      "linkId",
      "crid",
      "sprefix",
      "qid",
      "sr",
    ],
  },
];

/** Link shorteners and share hosts that redirect to the real page. */
const SHORT_HOSTS = new Set([
  "vm.tiktok.com",
  "vt.tiktok.com",
  "t.co",
  "bit.ly",
  "tinyurl.com",
  "ow.ly",
  "buff.ly",
  "dlvr.it",
  "lnkd.in",
  "goo.gl",
  "maps.app.goo.gl",
  "g.co",
  "amzn.to",
  "amzn.eu",
  "a.co",
  "pin.it",
  "spoti.fi",
  "apple.co",
  "imdb.to",
  "redd.it",
  "on.soundcloud.com",
  "share.google",
]);

/** `https://www.tiktok.com/t/<code>` is a short link on the main host. */
const SHORT_PATHS: { host: RegExp; path: RegExp }[] = [
  { host: /(^|\.)tiktok\.com$/, path: /^\/t\/[\w-]+\/?$/ },
  { host: /(^|\.)reddit\.com$/, path: /^\/r\/[^/]+\/s\/[\w-]+\/?$/ },
];

const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>"'`]+/i;
const BARE_DOMAIN = /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#][^\s]*)?$/i;

/**
 * The URL to capture from shared text: the first http(s) URL in it, or the whole text when it
 * looks like a bare domain ("example.com/page"). Trailing punctuation is trimmed.
 */
export function extractUrl(text: string | null | undefined): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  const match = URL_IN_TEXT.exec(trimmed);
  if (match) return match[0].replace(/[.,;:!?)\]}>]+$/, "");
  if (BARE_DOMAIN.test(trimmed)) return `https://${trimmed}`;
  return null;
}

/** Hostname without `www.`, lower-cased; null when unparseable. */
export function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * Canonical form used for dedupe and for sending: https, no `www.`, no fragment, no trailing
 * slash, sorted query, tracking parameters removed. Returns null for anything that isn't an
 * http(s) URL.
 */
export function normalizeCapturedUrl(raw: string): string | null {
  let normalized: string;
  try {
    normalized = normalizeUrl(raw.trim(), {
      defaultProtocol: "https",
      forceHttps: true,
      stripHash: true,
      stripWWW: true,
      removeQueryParameters: TRACKING_PARAMS,
      removeTrailingSlash: true,
      sortQueryParameters: true,
      removeDirectoryIndex: false,
    });
  } catch {
    return null;
  }
  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  for (const rule of HOST_PARAMS) {
    if (!rule.host.test(host)) continue;
    if (rule.remove === "all") url.search = "";
    else for (const p of rule.remove) url.searchParams.delete(p);
  }
  const out = url.toString();
  // URL#toString re-adds a slash for a bare origin; keep it consistent with normalize-url.
  return url.pathname === "/" && !url.search ? out.replace(/\/$/, "") : out;
}

/** True for link shorteners whose target we must look up before normalizing. */
export function isShortLink(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (SHORT_HOSTS.has(host)) return true;
  return SHORT_PATHS.some((s) => s.host.test(host) && s.path.test(parsed.pathname));
}

const SHORT_LINK_HOPS = 5;

/**
 * Follows a short link's redirects (up to 5 hops) without downloading pages. Returns the
 * final URL, or the input when it isn't a short link. Throws on network errors; callers
 * record that as a signal error and keep the original URL.
 */
export async function resolveShortLink(
  url: string,
  opts: { fetch?: FetchFn; timeoutMs?: number; userAgent?: string } = {},
): Promise<string> {
  if (!isShortLink(url)) return url;
  const fetchFn = opts.fetch ?? (globalThis.fetch as FetchFn);
  let current = url;
  for (let hop = 0; hop < SHORT_LINK_HOPS; hop++) {
    const res = await fetchFn(current, {
      method: "GET",
      redirect: "manual",
      headers: { "user-agent": opts.userAgent ?? DEFAULT_USER_AGENT },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 8_000),
    });
    // Drain the body so the connection is released.
    await res.body?.cancel().catch(() => undefined);
    const location = res.headers.get("location");
    if (res.status < 300 || res.status >= 400 || !location) return current;
    current = new URL(location, current).toString();
    if (!isShortLink(current)) return current;
  }
  return current;
}

export const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (compatible; Scrapbook/1.0; +https://scrapbook.akucz.com) link preview";
