/**
 * Running `http` site capabilities (ADR 0035) against a fake site: templates, the prelude,
 * redirects, rotated cookies, pagination, failures by reason, and fixture replay.
 */
import type { CapabilityDefinition } from "@scrapbook/sites/capability";
import type { StorageCookie } from "@scrapbook/sites/snapshot";
import { describe, expect, it } from "vite-plus/test";

import type { SessionCredential } from "./index";
import { buildCapabilityRequest, executeHttpCapability, replayFixture } from "./site-capability";
import { toCurl } from "./http";

const DOMAINS = ["shop.example.com"];

const cookie = (name: string, value: string): StorageCookie => ({
  name,
  value,
  domain: "shop.example.com",
  path: "/",
  expires: -1,
  httpOnly: true,
  secure: true,
  sameSite: "Lax",
});

const session = (cookies = [cookie("sid", "s1")]): SessionCredential => ({
  type: "session",
  domains: DOMAINS,
  cookies,
  headers: {},
  userAgent: "Test/1.0",
});

type Handler = (req: Request) => Response | Promise<Response>;

function fakeSite(handler: Handler) {
  const seen: Request[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const req = new Request(url, init);
    seen.push(req);
    return handler(req);
  };
  return { fetch, seen };
}

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers as Record<string, string>) },
  });

const search: CapabilityDefinition = {
  version: 1,
  key: "items.search",
  name: "Search items",
  effect: "write",
  input: {
    type: "object",
    properties: { q: { type: "string" }, page: { type: "integer", default: 1 } },
    required: ["q"],
  },
  output: {
    type: "array",
    items: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  execution: {
    kind: "http",
    prelude: {
      url: "https://shop.example.com/search",
      values: [
        { from: "html", name: "csrf", selector: "meta[name=csrf-token]", attribute: "content" },
      ],
    },
    request: {
      method: "POST",
      url: "https://shop.example.com/api/search",
      query: { page: "{{input.page}}" },
      headers: { "x-csrf-token": "{{prelude.csrf}}" },
      body: '{"query": input.q}',
    },
    response: { output: "body.results" },
    pagination: { next: "body.next ? {'page': input.page + 1}", maxPages: 3 },
  },
};

describe("http capabilities", () => {
  it("runs the prelude, sends the session and pages through results", async () => {
    const site = fakeSite(async (req) => {
      const u = new URL(req.url);
      if (u.pathname === "/search") {
        return new Response('<html><head><meta name="csrf-token" content="tok-1"></head></html>', {
          headers: { "content-type": "text/html", "set-cookie": "sid=s2; Path=/; Secure" },
        });
      }
      expect(req.headers.get("x-csrf-token")).toBe("tok-1");
      expect(await req.json()).toEqual({ query: "lamp" });
      const page = Number(u.searchParams.get("page"));
      return json({ results: [{ id: `r${page}` }], next: page < 2 });
    });
    const run = await executeHttpCapability(search, { q: "lamp" }, session(), {
      domains: DOMAINS,
      fetch: site.fetch,
    });
    expect(run).toMatchObject({ ok: true, output: [{ id: "r1" }, { id: "r2" }] });
    // The prelude's rotated cookie went with the requests after it, and is handed back.
    expect(site.seen[1]!.headers.get("cookie")).toBe("sid=s2");
    expect(run.cookies?.find((c) => c.name === "sid")?.value).toBe("s2");
    expect(run.responses.map((r) => r.status)).toEqual([200, 200, 200]);
  });

  it("follows redirects on the site and treats leaving it as an expired session", async () => {
    const def: CapabilityDefinition = {
      ...search,
      key: "me.get",
      effect: "read",
      input: { type: "object" },
      output: { type: "object" },
      execution: {
        kind: "http",
        request: { method: "GET", url: "https://shop.example.com/api/me" },
        response: {},
      },
    };
    const onSite = fakeSite((req) =>
      new URL(req.url).pathname === "/api/me"
        ? new Response(null, { status: 302, headers: { location: "/api/v2/me" } })
        : json({ name: "Ann" }),
    );
    expect(
      await executeHttpCapability(def, {}, session(), { domains: DOMAINS, fetch: onSite.fetch }),
    ).toMatchObject({
      ok: true,
      output: { name: "Ann" },
    });
    const off = fakeSite(
      () => new Response(null, { status: 302, headers: { location: "https://login.idp.test/" } }),
    );
    const run = await executeHttpCapability(def, {}, session(), {
      domains: DOMAINS,
      fetch: off.fetch,
    });
    expect(run).toMatchObject({ ok: false, reason: "session" });
    // The session never went to the other host.
    expect(off.seen.map((r) => new URL(r.url).hostname)).toEqual(["shop.example.com"]);
    const expired = fakeSite(() => json({ error: "nope" }, { status: 401 }));
    expect(
      await executeHttpCapability(def, {}, session(), { domains: DOMAINS, fetch: expired.fetch }),
    ).toMatchObject({
      ok: false,
      reason: "session",
      status: 401,
    });
  });

  it("says why it failed: input, status, prelude and output", async () => {
    const ok = fakeSite(
      () => new Response("<html></html>", { headers: { "content-type": "text/html" } }),
    );
    expect(
      await executeHttpCapability(search, {}, session(), { domains: DOMAINS, fetch: ok.fetch }),
    ).toMatchObject({
      ok: false,
      reason: "input",
    });
    expect(
      await executeHttpCapability(search, { q: "x" }, session(), {
        domains: DOMAINS,
        fetch: ok.fetch,
      }),
    ).toMatchObject({
      ok: false,
      reason: "prelude",
    });
    const changed = fakeSite((req) =>
      new URL(req.url).pathname === "/search"
        ? new Response('<meta name="csrf-token" content="t">', {
            headers: { "content-type": "text/html" },
          })
        : json({ results: [{ uuid: "no id any more" }] }),
    );
    expect(
      await executeHttpCapability(search, { q: "x" }, session(), {
        domains: DOMAINS,
        fetch: changed.fetch,
      }),
    ).toMatchObject({ ok: false, reason: "output", output: [{ uuid: "no id any more" }] });
    const down = fakeSite((req) =>
      new URL(req.url).pathname === "/search"
        ? new Response('<meta name="csrf-token" content="t">', {
            headers: { "content-type": "text/html" },
          })
        : json({}, { status: 503 }),
    );
    expect(
      await executeHttpCapability(search, { q: "x" }, session(), {
        domains: DOMAINS,
        fetch: down.fetch,
      }),
    ).toMatchObject({ ok: false, reason: "status", retryable: true, status: 503 });
  });

  it("renders curl with placeholders and replays fixtures offline", async () => {
    const built = await buildCapabilityRequest(
      search,
      { q: "lamp" },
      {
        type: "session",
        domains: DOMAINS,
        cookies: [],
        cookieHeader: "$SESSION_COOKIES",
        headers: {},
      },
    );
    expect(built.ok && toCurl(built.request)).toContain("x-csrf-token: $PRELUDE_CSRF");
    expect(built.ok && toCurl(built.request)).toContain("cookie: $SESSION_COOKIES");
    const fixture = {
      input: { q: "lamp", page: 1 },
      responses: [
        {
          method: "GET",
          url: "https://shop.example.com/search",
          status: 200,
          contentType: "text/html",
          body: '<meta name="csrf-token" content="t">',
        },
        {
          method: "POST",
          url: "https://shop.example.com/api/search?page=…",
          status: 200,
          contentType: "application/json",
          body: '{"results":[{"id":"a"}],"next":false}',
        },
      ],
      output: [{ id: "a" }],
      recordedAt: "2026-12-26T00:00:00Z",
    };
    expect(await replayFixture(search, fixture, { domains: DOMAINS })).toEqual({ ok: true });
    const edited = {
      ...search,
      execution: { ...search.execution, response: { output: "body.results.{'id': 'x'}" } },
    } as CapabilityDefinition;
    expect(await replayFixture(edited, fixture, { domains: DOMAINS })).toMatchObject({ ok: false });
  });
});
