/** The `session` credential (ADR 0033): a site's cookies, sent only to the site's domains. */
import { describe, expect, it } from "vite-plus/test";

import {
  type HttpRequest,
  applyCredential,
  credentialRefusal,
  placeholderCredential,
} from "./http";
import type { SessionCredential } from "./index";

const session: SessionCredential = {
  type: "session",
  domains: ["shop.example.com"],
  cookies: [
    {
      name: "sid",
      value: "abc",
      domain: ".shop.example.com",
      path: "/",
      expires: -1,
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
    },
    {
      name: "admin",
      value: "1",
      domain: "shop.example.com",
      path: "/admin",
      expires: -1,
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
    },
  ],
  headers: { "x-csrf-token": "tok" },
  userAgent: "Test/1.0",
};

const request = (url: string, headers: Record<string, string> = {}): HttpRequest => ({
  method: "GET",
  url,
  headers: new Headers(headers),
  body: null,
});

describe("session credentials", () => {
  it("sends the matching cookies, headers and user agent", () => {
    const req = request("https://api.shop.example.com/items");
    applyCredential(session, req);
    expect(req.headers.get("cookie")).toBe("sid=abc");
    expect(req.headers.get("x-csrf-token")).toBe("tok");
    expect(req.headers.get("user-agent")).toBe("Test/1.0");
    // A request's own user agent wins.
    const own = request("https://shop.example.com/admin/x", { "user-agent": "Mine" });
    applyCredential(session, own);
    expect(own.headers.get("cookie")).toBe("admin=1; sid=abc");
    expect(own.headers.get("user-agent")).toBe("Mine");
  });

  it("refuses to leave the site", () => {
    expect(credentialRefusal(session, "https://shop.example.com/x")).toBeNull();
    expect(credentialRefusal(session, "https://evil.test/x")).toMatch(/can't be sent to evil.test/);
    expect(credentialRefusal({ type: "bearer", token: "t" }, "https://evil.test/x")).toBeNull();
    expect(() =>
      applyCredential(session, request("https://shop.example.com.evil.test/")),
    ).toThrow();
  });

  it("has a placeholder for curl previews", () => {
    const shown = placeholderCredential(session);
    const req = request("https://shop.example.com/");
    applyCredential(shown, req);
    expect(req.headers.get("cookie")).toBe("$SESSION_COOKIES");
    expect(req.headers.get("x-csrf-token")).toBe("$X_CSRF_TOKEN");
    expect(JSON.stringify(shown)).not.toContain("abc");
  });
});
