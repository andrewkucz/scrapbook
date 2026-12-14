/**
 * Signals: what the classifier and rules know about a captured URL beyond the URL itself
 * (ADR 0005). Everything here comes from ScrapeLoom definitions, which are plain data:
 *
 * - `page-signals`: the curated `page-metadata` definition plus every JSON-LD `@type`.
 * - `oembed-endpoint`: a known provider's oEmbed endpoint (captions for video posts, whose
 *   pages are often blocked or rendered client-side).
 * - `oembed`: the curated discovery definition, for pages that advertise an endpoint.
 *
 * Signals never block capture: each failure is recorded in `errors` and the rest still runs.
 */
import { type FetchLike, type ScraperDefinition, isScraperError, run } from "@scrapeloom/core";
import {
  definitions as scrapeloomDefinitions,
  getDefinition,
  oembed,
  pageMetadata,
} from "@scrapeloom/definitions";

import oembedEndpointJson from "./definitions/oembed-endpoint.json" with { type: "json" };
import oembedProvidersJson from "./definitions/oembed-providers.json" with { type: "json" };
import { DEFAULT_USER_AGENT, type FetchFn, hostOf } from "./url";

export type Signals = {
  title?: string | null;
  description?: string | null;
  siteName?: string | null;
  image?: string | null;
  ogType?: string | null;
  jsonLdTypes?: string[] | null;
  caption?: string | null;
  author?: string | null;
  provider?: string | null;
  canonicalUrl?: string | null;
  resolvedUrl?: string | null;
  sources?: string[];
  errors?: { source: string; message: string }[];
};

type PageSignalsOutput = {
  url: string | null;
  title: string | null;
  description: string | null;
  image: string | null;
  siteName: string | null;
  type: string | null;
  author: string | null;
  jsonLdTypes: string[] | null;
};

type OembedOutput = {
  type?: string | null;
  title?: string | null;
  authorName?: string | null;
  providerName?: string | null;
  thumbnailUrl?: string | null;
};

/** The `page-metadata` fields signals use; fewer fields, fewer ways for a page to break a run. */
const PAGE_FIELDS = ["url", "title", "description", "image", "siteName", "type", "author"];

const pick = (obj: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]]));

/** `page-metadata`'s core fields, plus every schema.org type named in the page's JSON-LD. */
export const pageSignalsDefinition: ScraperDefinition = {
  ...pageMetadata,
  name: "page-signals",
  extract: {
    ...(pageMetadata.extract as Record<string, unknown>),
    fields: {
      ...pick((pageMetadata.extract as { fields: Record<string, unknown> }).fields, PAGE_FIELDS),
      jsonLdTypes: {
        from: "jsonLd",
        jsonata: "$distinct([$.`@type`, $.`@graph`.`@type`])",
      },
    },
  },
  // The curated output schema describes the full field set.
  output: undefined,
  example: {
    ...pick(pageMetadata.example as Record<string, unknown>, PAGE_FIELDS),
    jsonLdTypes: ["Article"],
  },
} as ScraperDefinition;

export const oembedEndpointDefinition = oembedEndpointJson as unknown as ScraperDefinition;

const OEMBED_PROVIDERS = oembedProvidersJson as { host: string; endpoint: string }[];

/** The known oEmbed endpoint for a URL's host (or a parent domain), if any. */
export function oembedEndpointFor(url: string): string | null {
  const host = hostOf(url);
  if (!host) return null;
  const hit = OEMBED_PROVIDERS.find((p) => host === p.host || host.endsWith(`.${p.host}`));
  return hit?.endpoint ?? null;
}

export type CollectOptions = {
  fetch?: FetchFn;
  /** Per request. */
  timeoutMs?: number;
  userAgent?: string;
};

/** A fetch that downloads each URL once per collection, so definitions share the page. */
function memoFetch(base: FetchFn): FetchLike {
  const cache = new Map<string, Promise<Response>>();
  return (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method !== "GET") return base(input, init);
    let hit = cache.get(input);
    if (!hit) {
      hit = base(input, init);
      cache.set(input, hit);
    }
    return hit.then((r) => r.clone());
  };
}

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, 2_000) : null;

function errorMessage(e: unknown): string {
  if (isScraperError(e)) return e.message;
  return e instanceof Error ? e.message : String(e);
}

/**
 * Collects signals for one URL. Never throws: failures land in `errors`. Only fields that
 * were found are set.
 */
export async function collectSignals(url: string, opts: CollectOptions = {}): Promise<Signals> {
  const fetch = memoFetch(opts.fetch ?? (globalThis.fetch as FetchFn));
  const fetchOptions: RequestInit = {
    headers: {
      "user-agent": opts.userAgent ?? DEFAULT_USER_AGENT,
      "accept-language": "en;q=0.9, *;q=0.5",
    },
    signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
  };
  const out: Signals = { sources: [], errors: [] };
  const set = <K extends keyof Signals>(key: K, value: Signals[K] | null | undefined) => {
    if (value !== null && value !== undefined && out[key] == null) out[key] = value;
  };

  const endpoint = oembedEndpointFor(url);
  const [page, known] = await Promise.allSettled([
    run<PageSignalsOutput>(pageSignalsDefinition, {
      inputs: { url },
      fetch,
      fetchOptions,
      validateOutput: false,
    }),
    endpoint
      ? run<OembedOutput>(oembedEndpointDefinition, {
          inputs: { endpoint, url },
          fetch,
          fetchOptions,
          validateOutput: false,
        })
      : Promise.resolve(null),
  ]);

  let oembedData: OembedOutput | null = null;
  if (known.status === "fulfilled" && known.value) {
    oembedData = known.value;
    out.sources!.push("oembed-endpoint");
  } else if (known.status === "rejected") {
    out.errors!.push({ source: "oembed-endpoint", message: errorMessage(known.reason) });
  }

  if (page.status === "fulfilled") {
    const p = page.value;
    out.sources!.push("page-signals");
    set("title", text(p.title));
    set("description", text(p.description));
    set("image", text(p.image));
    set("siteName", text(p.siteName));
    set("ogType", text(p.type));
    set("author", text(p.author));
    const types = (p.jsonLdTypes ?? []).flat().filter((t): t is string => typeof t === "string");
    if (types.length) out.jsonLdTypes = [...new Set(types)];
    if (p.url && p.url !== url) set("canonicalUrl", p.url);
    // Pages that advertise an oEmbed endpoint (and have no known one): one more request.
    if (!endpoint) {
      try {
        oembedData = await run<OembedOutput>(oembed, {
          inputs: { url },
          fetch,
          fetchOptions,
          validateOutput: false,
        });
        out.sources!.push("oembed");
      } catch {
        // Most pages have no oEmbed link; that isn't an error worth showing.
      }
    }
  } else {
    out.errors!.push({ source: "page-signals", message: errorMessage(page.reason) });
  }

  if (oembedData) {
    set("caption", text(oembedData.title));
    set("author", text(oembedData.authorName));
    set("provider", text(oembedData.providerName));
    set("image", text(oembedData.thumbnailUrl));
    set("title", text(oembedData.title));
  }
  if (!out.errors!.length) delete out.errors;
  return out;
}

// ---------- Any ScrapeLoom definition that takes just a URL (enrichers, ADR 0024) ----------

/** Library definitions whose only required input is `url`. */
export function urlDefinitions(): { name: string; description: string }[] {
  return Object.values(scrapeloomDefinitions as Record<string, ScraperDefinition>)
    .filter((d) => {
      const inputs = d.inputs as { required?: string[]; properties?: Record<string, unknown> };
      const required = inputs.required ?? [];
      return required.length === 1 && required[0] === "url";
    })
    .map((d) => ({ name: d.name, description: d.description ?? "" }))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

/** Runs a library definition on a URL. Throws with ScrapeLoom's message on failure. */
export async function runUrlDefinition(
  name: string,
  url: string,
  opts: { fetch?: FetchFn; timeoutMs?: number; userAgent?: string } = {},
): Promise<unknown> {
  const def = getDefinition(name) as ScraperDefinition | undefined;
  if (!def) throw new Error(`Unknown ScrapeLoom definition "${name}"`);
  try {
    return await run(def, {
      inputs: { url },
      fetch: (opts.fetch ?? globalThis.fetch) as FetchLike,
      fetchOptions: {
        headers: { "user-agent": opts.userAgent ?? DEFAULT_USER_AGENT },
        signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
      },
      validateOutput: false,
    });
  } catch (e) {
    throw new Error(errorMessage(e));
  }
}
