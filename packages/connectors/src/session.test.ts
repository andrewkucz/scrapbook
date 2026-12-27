/**
 * The `session` credential (ADR 0038): a Scrape Weaver website connection. Requests go through
 * Weaver's proxy, only to the site's domains; scrapbook never holds the cookies.
 */
import { describe, expect, it } from "vite-plus/test";

import {
  type HttpRequest,
  applyCredential,
  credentialRefusal,
  fetchFor,
  placeholderCredential,
  sendHttp,
  urlInDomains,
} from "./http";
import type { ActionContext, SessionCredential } from "./index";

const sent: { url: string; init?: RequestInit }[] = [];
const session: SessionCredential = {
  type: "session",
  connectionId: "conn_1",
  domains: ["shop.example.com"],
  fetch: async (url, init) => {
    sent.push({ url, init });
    return Response.json({ id: 7 });
  },
};

const request = (url: string, headers: Record<string, string> = {}): HttpRequest => ({
  method: "GET",
  url,
  headers: new Headers(headers),
  body: null,
});

const ctx = (credential: ActionContext["credential"]): ActionContext => ({
  credential,
  idempotencyKey: "k",
  signal: new AbortController().signal,
  state: { get: async () => null, put: async () => {} },
  log: () => {},
});

describe("session credentials", () => {
  it("adds nothing itself: the proxy carries the session", () => {
    const req = request("https://api.shop.example.com/items");
    applyCredential(session, req);
    expect([...req.headers.keys()]).toEqual([]);
  });

  it("sends through the connection's proxy, not the fallback fetch", async () => {
    sent.length = 0;
    const fallback = async () => {
      throw new Error("not the proxy");
    };
    const result = await sendHttp(request("https://shop.example.com/orders"), ctx(session), {
      fetch: fallback,
    });
    expect(result).toMatchObject({ ok: true, ref: { id: "7" } });
    expect(sent.map((s) => s.url)).toEqual(["https://shop.example.com/orders"]);
    expect(fetchFor({ type: "none" }, fallback)).toBe(fallback);
  });

  it("keeps the proxy's answer on whether a failure is retryable", async () => {
    const refused: SessionCredential = {
      ...session,
      fetch: async () => {
        throw Object.assign(new Error("Sign in again"), { retryable: false });
      },
    };
    const result = await sendHttp(request("https://shop.example.com/"), ctx(refused));
    expect(result).toEqual({ ok: false, error: "Request failed: Sign in again", retryable: false });
  });

  it("refuses to leave the site", () => {
    expect(credentialRefusal(session, "https://shop.example.com/x")).toBeNull();
    expect(credentialRefusal(session, "https://evil.test/x")).toMatch(/can't be sent to evil.test/);
    expect(credentialRefusal({ type: "bearer", token: "t" }, "https://evil.test/x")).toBeNull();
    expect(() =>
      applyCredential(session, request("https://shop.example.com.evil.test/")),
    ).toThrow();
    expect(urlInDomains("https://www.shop.example.com/", ["www.shop.example.com"])).toBe(true);
    expect(urlInDomains("ftp://shop.example.com/", ["shop.example.com"])).toBe(false);
  });

  it("has a placeholder for curl previews that can't send anything", async () => {
    const shown = placeholderCredential(session);
    const req = request("https://shop.example.com/");
    applyCredential(shown, req);
    expect(req.headers.get("cookie")).toBe("$SESSION_COOKIES");
    expect(shown).not.toHaveProperty("fetch");
    const result = await sendHttp(req, ctx(shown));
    expect(result).toMatchObject({ ok: false, error: /can't send requests/ });
  });
});
