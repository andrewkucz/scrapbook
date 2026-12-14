import { readFileSync } from "node:fs";

import { describe, expect, it } from "vite-plus/test";

import { collectSignals, oembedEndpointFor } from "./signals";
import { extractUrl, isShortLink, normalizeCapturedUrl, resolveShortLink } from "./url";

const page = readFileSync(new URL("./fixtures/video-page.html", import.meta.url), "utf8");

/** Answers from a map of URL → response; anything else is a 404. Records requests. */
function fakeFetch(routes: Record<string, () => Response>) {
  const calls: string[] = [];
  const fetch = async (input: string) => {
    calls.push(input);
    const handler = routes[input];
    return handler ? handler() : new Response("not found", { status: 404 });
  };
  return { fetch, calls };
}

const html = (body: string) => () =>
  new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
const json = (body: unknown) => () =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

describe("extractUrl", () => {
  it("finds the URL in shared text", () => {
    expect(extractUrl("Check this out! https://vm.tiktok.com/ZMabc123/ via the app")).toBe(
      "https://vm.tiktok.com/ZMabc123/",
    );
    expect(extractUrl("(see https://example.com/a?b=1).")).toBe("https://example.com/a?b=1");
    expect(extractUrl("example.com/page")).toBe("https://example.com/page");
    expect(extractUrl("just some words")).toBeNull();
    expect(extractUrl(null)).toBeNull();
  });
});

describe("normalizeCapturedUrl", () => {
  it("strips tracking, www, fragments and trailing slashes", () => {
    expect(
      normalizeCapturedUrl("HTTP://WWW.Example.com/Page/?utm_source=x&b=2&a=1&fbclid=zzz#top"),
    ).toBe("https://example.com/Page?a=1&b=2");
    expect(normalizeCapturedUrl("example.com")).toBe("https://example.com");
  });

  it("drops share junk on known hosts", () => {
    expect(
      normalizeCapturedUrl(
        "https://www.tiktok.com/@cook/video/7312345678901234567?_r=1&_t=8abc&is_from_webapp=1&sender_device=pc",
      ),
    ).toBe("https://tiktok.com/@cook/video/7312345678901234567");
    expect(normalizeCapturedUrl("https://x.com/someone/status/1?s=20&t=abc")).toBe(
      "https://x.com/someone/status/1",
    );
    // A YouTube timestamp identifies the moment, so it stays.
    expect(normalizeCapturedUrl("https://youtu.be/abc?si=share&t=42")).toBe(
      "https://youtu.be/abc?t=42",
    );
  });

  it("rejects non-web URLs", () => {
    expect(normalizeCapturedUrl("mailto:someone@example.com")).toBeNull();
    expect(normalizeCapturedUrl("not a url at all")).toBeNull();
  });
});

describe("short links", () => {
  it("knows shortener hosts and paths", () => {
    expect(isShortLink("https://vm.tiktok.com/ZMabc/")).toBe(true);
    expect(isShortLink("https://www.tiktok.com/t/ZTabc/")).toBe(true);
    expect(isShortLink("https://maps.app.goo.gl/xyz")).toBe(true);
    expect(isShortLink("https://www.tiktok.com/@cook/video/1")).toBe(false);
  });

  it("follows redirects without downloading pages", async () => {
    const { fetch, calls } = fakeFetch({
      "https://bit.ly/abc": () =>
        new Response(null, { status: 301, headers: { location: "https://t.co/def" } }),
      "https://t.co/def": () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://example.com/final?utm_source=x" },
        }),
    });
    expect(await resolveShortLink("https://bit.ly/abc", { fetch })).toBe(
      "https://example.com/final?utm_source=x",
    );
    expect(calls).toEqual(["https://bit.ly/abc", "https://t.co/def"]);
    expect(await resolveShortLink("https://example.com/x", { fetch })).toBe(
      "https://example.com/x",
    );
  });
});

describe("collectSignals", () => {
  it("reads metadata, JSON-LD types and a discovered oEmbed caption", async () => {
    const url = "https://video.example/@cook/video/123";
    const { fetch, calls } = fakeFetch({
      [url]: html(page),
      "https://video.example/oembed?url=https%3A%2F%2Fvideo.example%2F%40cook%2Fvideo%2F123": json({
        type: "video",
        title: "Weeknight noodles in 15 minutes #dinner",
        author_name: "cook",
        provider_name: "ExampleVideo",
      }),
    });
    const s = await collectSignals(url, { fetch });
    expect(s).toMatchObject({
      title: "Weeknight noodles in 15 minutes",
      description: "Quick dinner idea #dinner #easy",
      image: "https://cdn.example/thumb.jpg",
      siteName: "ExampleVideo",
      ogType: "video.other",
      jsonLdTypes: ["VideoObject", "Organization", "Brand"],
      caption: "Weeknight noodles in 15 minutes #dinner",
      author: "cook",
      provider: "ExampleVideo",
      sources: ["page-signals", "oembed"],
    });
    expect(s.errors).toBeUndefined();
    // The page is downloaded once and shared by both definitions.
    expect(calls.filter((c) => c === url)).toHaveLength(1);
  });

  it("uses a known provider's endpoint when the page is blocked", async () => {
    const url = "https://tiktok.com/@cook/video/7312345678901234567";
    expect(oembedEndpointFor(url)).toBe("https://www.tiktok.com/oembed");
    const { fetch } = fakeFetch({
      [url]: () => new Response("Access denied", { status: 403 }),
      [`https://www.tiktok.com/oembed?format=json&url=${encodeURIComponent(url)}`]: json({
        title: "Crispy rice salad 🥗 #recipe #easydinner",
        author_name: "cook",
        provider_name: "TikTok",
        thumbnail_url: "https://p16.example/thumb.jpeg",
      }),
    });
    const s = await collectSignals(url, { fetch });
    expect(s).toMatchObject({
      caption: "Crispy rice salad 🥗 #recipe #easydinner",
      title: "Crispy rice salad 🥗 #recipe #easydinner",
      provider: "TikTok",
      image: "https://p16.example/thumb.jpeg",
      sources: ["oembed-endpoint"],
    });
    expect(s.errors).toEqual([{ source: "page-signals", message: expect.any(String) }]);
  });

  it("survives pages that trip unused metadata fields", async () => {
    // Two keywords tags broke page-metadata's keywords field before ScrapeLoom 1.2.0.
    const url = "https://clips.example/watch?v=1";
    const { fetch } = fakeFetch({
      [url]: html(readFileSync(new URL("./fixtures/keywords-page.html", import.meta.url), "utf8")),
    });
    const s = await collectSignals(url, { fetch });
    expect(s.title).toBe("A music video");
    expect(s.errors).toBeUndefined();
  });

  it("never throws", async () => {
    const fetch = async () => {
      throw new Error("offline");
    };
    const s = await collectSignals("https://example.com/x", { fetch });
    expect(s.errors?.[0]).toMatchObject({ source: "page-signals" });
    expect(s.sources).toEqual([]);
  });
});
