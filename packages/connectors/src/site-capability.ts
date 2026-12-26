/**
 * Running `http` site capabilities (ADR 0035): renders the request from its template, runs the
 * prelude, follows redirects inside the site, keeps the cookies the site rotates, pages through
 * results, maps the response with JSONata and checks the output against its schema.
 *
 * Everything here is deterministic and fetch-injected, so a capability's fixtures (recorded,
 * redacted responses) replay offline: `replayFixture` is what tests and saves run.
 */
import {
  type CapabilityDefinition,
  type CapabilityFixture,
  type FixtureResponse,
  type HttpExecution,
  readPath,
  renderTemplate,
  withInputDefaults,
} from "@scrapbook/sites/capability";
import { applySetCookies } from "@scrapbook/sites/cookies";
import { urlInDomains } from "@scrapbook/sites/domains";
import { stripUrl } from "@scrapbook/sites/outline";
import type { StorageCookie } from "@scrapbook/sites/snapshot";
import { load } from "cheerio";

import type { Credential } from "./index";
import { type HttpRequest, applyCredential, credentialRefusal } from "./http";
import { evaluateMapping } from "./mapping";
import { validateActionInput } from "./validate";

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/** Why a run failed; drift detection looks at `status`, `output` and `prelude` (ADR 0035). */
export type CapabilityFailure =
  | "input"
  | "mapping"
  | "prelude"
  /** Browser workflows: a step's element wasn't there. */
  | "step"
  | "status"
  | "output"
  | "session"
  | "network"
  | "refused";

export type CapabilityRun =
  | {
      ok: true;
      output: unknown;
      status: number | null;
      responses: FixtureResponse[];
      /** The session's cookies after the run, when the site changed them. */
      cookies: StorageCookie[] | null;
    }
  | {
      ok: false;
      error: string;
      reason: CapabilityFailure;
      retryable: boolean;
      status?: number;
      responses: FixtureResponse[];
      cookies: StorageCookie[] | null;
      /** The output that didn't match the schema, or the body that didn't parse. */
      output?: unknown;
    };

export type HttpCapabilityOptions = {
  /** The site's domains: requests and redirects stay inside them. */
  domains: string[];
  fetch?: FetchFn;
  signal?: AbortSignal;
  log?: (message: string) => void;
  /** Called before every request (per-site pacing). */
  beforeRequest?: () => Promise<void>;
  timeoutMs?: number;
};

const MAX_REDIRECTS = 5;
const MAX_BODY = 5 * 1024 * 1024;
const FIXTURE_BODY = 200_000;

class Failed extends Error {
  constructor(
    message: string,
    readonly reason: CapabilityFailure,
    readonly retryable = false,
    readonly status?: number,
    readonly output?: unknown,
  ) {
    super(message);
  }
}

type Sent = { status: number; url: string; headers: Headers; text: string; body: unknown };

function parseBody(text: string, contentType: string | null): unknown {
  const ct = (contentType ?? "").toLowerCase();
  const t = text.trim();
  if (ct.includes("json") || t.startsWith("{") || t.startsWith("[")) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      // Not JSON.
    }
  }
  return text;
}

function plainHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, name) => {
    if (name !== "set-cookie") out[name] = value;
  });
  return out;
}

/** Runs one capability's HTTP plumbing, keeping cookies and responses across requests. */
class Session {
  readonly responses: FixtureResponse[] = [];
  cookies: StorageCookie[] | null;
  changed = false;

  constructor(
    private readonly credential: Credential,
    private readonly opts: HttpCapabilityOptions,
  ) {
    this.cookies = credential.type === "session" ? credential.cookies : null;
  }

  private current(): Credential {
    return this.credential.type === "session" && this.cookies
      ? { ...this.credential, cookies: this.cookies }
      : this.credential;
  }

  async send(request: HttpRequest): Promise<Sent> {
    const fetchFn = this.opts.fetch ?? (globalThis.fetch as FetchFn);
    let url = request.url;
    let method = request.method;
    let body = request.body;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!urlInDomains(url, this.opts.domains)) {
        throw new Failed(
          hop
            ? `The site redirected to ${new URL(url).hostname}, off the site: the session may have expired`
            : `${url} isn't on the site's domains`,
          hop ? "session" : "refused",
        );
      }
      const refused = credentialRefusal(this.credential, url);
      if (refused) throw new Failed(refused, "refused");
      const req: HttpRequest = { method, url, headers: new Headers(request.headers), body };
      applyCredential(this.current(), req);
      await this.opts.beforeRequest?.();
      this.opts.log?.(`${method} ${stripUrl(req.url)}`);
      let res: Response;
      try {
        res = await fetchFn(req.url, {
          method,
          headers: req.headers,
          body: body ?? undefined,
          redirect: "manual",
          signal: AbortSignal.any([
            this.opts.signal ?? new AbortController().signal,
            AbortSignal.timeout(this.opts.timeoutMs ?? 30_000),
          ]),
        });
      } catch (e) {
        throw new Failed(`Request failed: ${(e as Error).message}`, "network", true);
      }
      if (this.cookies) {
        const applied = applySetCookies(this.cookies, req.url, res.headers.getSetCookie?.() ?? []);
        if (applied.changed) {
          this.cookies = applied.cookies;
          this.changed = true;
        }
      }
      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location) {
        this.opts.log?.(`→ ${res.status}`);
        url = new URL(location, url).toString();
        // Like browsers: 303 (and 301/302 after a POST) turn into a GET without a body.
        if (
          res.status === 303 ||
          ((res.status === 301 || res.status === 302) && method !== "GET")
        ) {
          method = "GET";
          body = null;
        }
        continue;
      }
      const text = await res.text().catch(() => "");
      if (text.length > MAX_BODY) throw new Failed("The response is over 5 MB", "status");
      this.opts.log?.(`→ ${res.status}`);
      const contentType = res.headers.get("content-type");
      this.responses.push({
        method,
        url: stripUrl(url),
        status: res.status,
        contentType,
        headers: plainHeaders(res.headers),
        body: text.slice(0, FIXTURE_BODY),
      });
      return {
        status: res.status,
        url,
        headers: res.headers,
        text,
        body: parseBody(text, contentType),
      };
    }
    throw new Failed("Too many redirects", "status");
  }

  cookieValue(name: string): string | null {
    return this.cookies?.find((c) => c.name === name)?.value ?? null;
  }
}

function checkStatus(sent: Sent, expected: number[] | undefined) {
  const ok = expected ? expected.includes(sent.status) : sent.status >= 200 && sent.status < 300;
  if (ok) return;
  if (sent.status === 401) {
    throw new Failed(
      "The site answered 401: the session expired; sign in again",
      "session",
      false,
      401,
    );
  }
  const retryable = sent.status === 408 || sent.status === 429 || sent.status >= 500;
  const detail =
    typeof sent.body === "object" && sent.body
      ? ((sent.body as Record<string, unknown>).message ??
        (sent.body as Record<string, unknown>).error)
      : null;
  throw new Failed(
    `The site answered ${sent.status}${typeof detail === "string" ? `: ${detail.slice(0, 200)}` : ""}`,
    "status",
    retryable,
    sent.status,
  );
}

function extractPrelude(ex: HttpExecution, sent: Sent, session: Session): Record<string, string> {
  const values: Record<string, string> = {};
  let $: ReturnType<typeof load> | null = null;
  for (const v of ex.prelude?.values ?? []) {
    let value: unknown = null;
    switch (v.from) {
      case "html": {
        $ ??= load(sent.text);
        const el = $(v.selector).first();
        value = el.length ? (v.attribute ? el.attr(v.attribute) : el.text().trim()) : null;
        break;
      }
      case "json":
        value = readPath(sent.body, v.path);
        break;
      case "cookie":
        value = session.cookieValue(v.cookie);
        break;
      case "header":
        value = sent.headers.get(v.header);
        break;
      case "regex":
        value = new RegExp(v.pattern).exec(sent.text)?.[1] ?? null;
        break;
    }
    if (value === null || value === undefined || value === "") {
      throw new Failed(
        `The prelude found no "${v.name}" (${v.from}) on ${stripUrl(sent.url)}`,
        "prelude",
      );
    }
    values[v.name] = typeof value === "string" ? value : JSON.stringify(value);
  }
  return values;
}

/** The request for an input (and prelude values). Templates fill the URL, query and headers. */
export async function renderCapabilityRequest(
  ex: HttpExecution,
  input: Record<string, unknown>,
  prelude: Record<string, string>,
): Promise<HttpRequest> {
  const vars = { input, prelude };
  const missing: string[] = [];
  const url = renderTemplate(ex.request.url, vars, { encode: true });
  missing.push(...url.missing);
  let u: URL;
  try {
    u = new URL(url.text);
  } catch {
    throw new Failed(`The URL template gave "${url.text}", which isn't a URL`, "input");
  }
  for (const [name, value] of Object.entries(ex.request.query ?? {})) {
    const r = renderTemplate(value, vars);
    // An optional input left empty leaves its parameter out.
    if (r.text === "") continue;
    u.searchParams.set(name, r.text);
  }
  const headers = new Headers({ accept: "application/json, text/html;q=0.9, */*;q=0.8" });
  for (const [name, value] of Object.entries(ex.request.headers ?? {})) {
    const r = renderTemplate(value, vars);
    missing.push(...r.missing);
    headers.set(name, r.text);
  }
  if (missing.length) {
    throw new Failed(`The input has no value for ${[...new Set(missing)].join(", ")}`, "input");
  }
  let body: string | null = null;
  if (ex.request.body) {
    let value: unknown;
    try {
      value = await evaluateMapping(ex.request.body, vars);
    } catch (e) {
      throw new Failed(`The body mapping failed: ${(e as Error).message}`, "mapping");
    }
    if (ex.request.bodyType === "form") {
      const params = new URLSearchParams();
      if (value && typeof value === "object") {
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
          if (v !== null && v !== undefined)
            params.set(k, typeof v === "string" ? v : JSON.stringify(v));
        }
      }
      body = params.toString();
      headers.set("content-type", "application/x-www-form-urlencoded");
    } else {
      body = JSON.stringify(value ?? {});
      headers.set("content-type", "application/json");
    }
  }
  return { method: ex.request.method, url: u.toString(), headers, body };
}

/** Runs an `http` capability with a credential (a site session, or none in tests). */
export async function executeHttpCapability(
  def: CapabilityDefinition,
  rawInput: unknown,
  credential: Credential,
  opts: HttpCapabilityOptions,
): Promise<CapabilityRun> {
  const ex = def.execution;
  const session = new Session(credential, opts);
  const done = () => ({
    responses: session.responses,
    cookies: session.changed ? session.cookies : null,
  });
  try {
    if (ex.kind !== "http") throw new Failed("Not an HTTP capability", "refused");
    let input = withInputDefaults(def.input, rawInput);
    const issues = validateActionInput(def.input, input);
    if (issues.length) {
      throw new Failed(
        `The input doesn't fit: ${issues.map((i) => `${i.path || "input"} ${i.message}`).join("; ")}`,
        "input",
      );
    }
    let prelude: Record<string, string> = {};
    if (ex.prelude) {
      const r = renderTemplate(ex.prelude.url, { input }, { encode: true });
      if (r.missing.length)
        throw new Failed(`The input has no value for ${r.missing.join(", ")}`, "input");
      const sent = await session.send({
        method: "GET",
        url: r.text,
        headers: new Headers({ accept: "text/html,application/json;q=0.9,*/*;q=0.8" }),
        body: null,
      });
      checkStatus(sent, undefined);
      prelude = extractPrelude(ex, sent, session);
    }
    const pages = ex.pagination ? (ex.pagination.maxPages ?? 5) : 1;
    const outputs: unknown[] = [];
    let status: number | null = null;
    for (let page = 1; page <= pages; page++) {
      const sent = await session.send(await renderCapabilityRequest(ex, input, prelude));
      status = sent.status;
      checkStatus(sent, ex.response.status);
      let output: unknown;
      try {
        output = await evaluateMapping(ex.response.output ?? "body", {
          body: sent.body,
          status: sent.status,
          headers: plainHeaders(sent.headers),
          input,
          prelude,
        });
      } catch (e) {
        throw new Failed(
          `The output mapping failed: ${(e as Error).message}`,
          "output",
          false,
          sent.status,
          sent.body,
        );
      }
      if (!ex.pagination) {
        outputs.push(output);
        break;
      }
      if (!Array.isArray(output)) {
        throw new Failed(
          "With pagination, each page's output must be a list",
          "output",
          false,
          sent.status,
          output,
        );
      }
      outputs.push(...output);
      if (page === pages || !output.length) break;
      let next: unknown;
      try {
        next = await evaluateMapping(ex.pagination.next, { body: sent.body, input, output, page });
      } catch (e) {
        throw new Failed(`The pagination mapping failed: ${(e as Error).message}`, "mapping");
      }
      if (!next || typeof next !== "object" || Array.isArray(next)) break;
      input = { ...input, ...(next as Record<string, unknown>) };
    }
    const output = ex.pagination ? outputs : outputs[0];
    const outputIssues = validateActionInput(def.output, output);
    if (outputIssues.length) {
      throw new Failed(
        `The output doesn't match its schema: ${outputIssues
          .slice(0, 5)
          .map((i) => `${i.path || "output"} ${i.message}`)
          .join("; ")}`,
        "output",
        false,
        status ?? undefined,
        output,
      );
    }
    return { ok: true, output, status, ...done() };
  } catch (e) {
    if (e instanceof Failed) {
      return {
        ok: false,
        error: e.message,
        reason: e.reason,
        retryable: e.retryable,
        ...(e.status !== undefined ? { status: e.status } : {}),
        ...(e.output !== undefined ? { output: e.output } : {}),
        ...done(),
      };
    }
    return {
      ok: false,
      error: (e as Error).message,
      reason: "refused",
      retryable: false,
      ...done(),
    };
  }
}

/**
 * "Copy as curl": the main request for an input, with prelude values as `$PRELUDE_<NAME>`
 * shell variables. The credential is a placeholder one.
 */
export async function buildCapabilityRequest(
  def: CapabilityDefinition,
  input: unknown,
  credential: Credential,
): Promise<{ ok: true; request: HttpRequest } | { ok: false; error: string }> {
  const ex = def.execution;
  if (ex.kind !== "http")
    return { ok: false, error: "Browser workflows run in the bridge, not with curl" };
  try {
    const prelude = Object.fromEntries(
      (ex.prelude?.values ?? []).map((v) => [v.name, `$PRELUDE_${v.name.toUpperCase()}`]),
    );
    const request = await renderCapabilityRequest(ex, withInputDefaults(def.input, input), prelude);
    applyCredential(credential, request);
    return { ok: true, request };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value as Record<string, unknown>).toSorted(([a], [b]) =>
            a.localeCompare(b),
          ),
        )
      : value,
  );

/**
 * Replays a fixture offline: the recorded responses answer the requests in order, and the
 * output must equal the recorded one. `browser` fixtures replay the output mapping over what was
 * extracted.
 */
export async function replayFixture(
  def: CapabilityDefinition,
  fixture: CapabilityFixture,
  opts: { domains: string[] },
): Promise<{ ok: true } | { ok: false; error: string; output?: unknown }> {
  const ex = def.execution;
  let output: unknown;
  if (ex.kind === "browser") {
    try {
      output = await evaluateMapping(ex.output, {
        extracted: fixture.extracted ?? {},
        input: withInputDefaults(def.input, fixture.input),
        url: "",
      });
    } catch (e) {
      return { ok: false, error: `The output mapping failed: ${(e as Error).message}` };
    }
    const issues = validateActionInput(def.output, output);
    if (issues.length) {
      return {
        ok: false,
        error: `The output doesn't match its schema: ${issues[0]!.path} ${issues[0]!.message}`,
        output,
      };
    }
  } else {
    const queue = [...(fixture.responses ?? [])];
    const fake: FetchFn = async (url) => {
      const next = queue.shift();
      if (!next) throw new Error(`No recorded response left for ${stripUrl(url)}`);
      return new Response([204, 205, 304].includes(next.status) ? null : next.body, {
        status: next.status,
        headers: {
          ...next.headers,
          ...(next.contentType ? { "content-type": next.contentType } : {}),
        },
      });
    };
    const run = await executeHttpCapability(
      def,
      fixture.input,
      { type: "none" },
      { domains: opts.domains, fetch: fake },
    );
    if (!run.ok) return { ok: false, error: run.error, output: run.output };
    output = run.output;
  }
  if (canonical(output) !== canonical(fixture.output)) {
    return { ok: false, error: "The output differs from the recorded one", output };
  }
  return { ok: true };
}
