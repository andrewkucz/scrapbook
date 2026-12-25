import type { FieldDef } from "@scrapbook/fields/defs";
import { describe, expect, it } from "vite-plus/test";

import {
  canRefresh,
  configTemplate,
  defaultSelection,
  formatValue,
  parseConfig,
  presetSchemes,
  providerProblem,
  refId,
  stringifyConfig,
} from "./enrichers";

const fields = [
  { id: "1", key: "link", name: "Link", kind: "url", options: {} },
  { id: "2", key: "ref", name: "Ref", kind: "externalRef", options: {} },
] as unknown as FieldDef[];

describe("providers", () => {
  it("accepts lowercase keys", () => {
    expect(providerProblem("open_lib-2")).toBeNull();
    expect(providerProblem("")).toBeNull();
    expect(providerProblem("Open Lib")).toMatch(/Lowercase/);
  });
});

describe("config", () => {
  it("accepts the templates", () => {
    for (const kind of ["http", "scrapeloom"] as const) {
      expect(parseConfig(kind, stringifyConfig(configTemplate(kind))).ok).toBe(true);
    }
  });
  it("reports JSON and schema problems", () => {
    expect(parseConfig("http", "{")).toMatchObject({ ok: false });
    expect(parseConfig("http", "[]")).toEqual({
      ok: false,
      error: "The config must be a JSON object.",
    });
    expect(parseConfig("http", "{}")).toEqual({
      ok: false,
      error: "An HTTP lookup needs a search, a fetch by id, or both.",
    });
    const bad = parseConfig("http", '{"search": {"url": "x"}}');
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.error).toMatch(/^search\.results/);
    expect(parseConfig("scrapeloom", "{}")).toMatchObject({ ok: false });
  });
});

describe("preset credentials", () => {
  it("fixes the API key header name", () => {
    expect(presetSchemes("Places", { type: "apiKey", name: "X-Key", help: "" })).toEqual([
      { name: "Places", credential: { type: "apiKey", in: "header", name: "X-Key" } },
    ]);
  });
  it("offers a bearer token", () => {
    expect(presetSchemes("Svc", { type: "bearer", help: "" })).toEqual([
      { name: "Svc", credential: { type: "bearer" } },
    ]);
    expect(presetSchemes("None", null)).toEqual([]);
  });
});

describe("refresh", () => {
  const http = { kind: "http" as const, config: { lookup: { url: "x" } }, refField: "ref" };
  it("needs a lookup and a stored id for HTTP", () => {
    expect(canRefresh(http, { ref: { provider: "p", id: "9" } }, fields)).toBe(true);
    expect(canRefresh(http, {}, fields)).toBe(false);
    expect(canRefresh({ ...http, config: {} }, { ref: { id: "9" } }, fields)).toBe(false);
    expect(canRefresh({ ...http, refField: null }, { ref: { id: "9" } }, fields)).toBe(false);
  });
  it("needs a URL for ScrapeLoom", () => {
    const sl = { kind: "scrapeloom" as const, config: { definition: "d" }, refField: null };
    expect(canRefresh(sl, { link: "https://example.com" }, fields)).toBe(true);
    expect(canRefresh(sl, { link: "nope" }, fields)).toBe(false);
    expect(
      canRefresh(
        { ...sl, config: { definition: "d", urlField: "other" } },
        { link: "https://x" },
        fields,
      ),
    ).toBe(false);
  });
  it("reads ref ids", () => {
    expect(refId({ id: "a/1" })).toBe("a/1");
    expect(refId("a")).toBeNull();
    expect(refId(null)).toBeNull();
  });
});

describe("review", () => {
  it("ticks what the server applies", () => {
    expect([
      ...defaultSelection([
        { field: "a", apply: true },
        { field: "b", apply: false },
      ]),
    ]).toEqual(["a"]);
  });
  it("formats values", () => {
    expect(formatValue(null)).toBe("—");
    expect(formatValue(["x", "y"])).toBe("x, y");
    expect(formatValue({ provider: "p", id: "1", url: "u" })).toBe("p: 1");
    expect(formatValue({ lat: 1, lng: 2 })).toBe("1, 2");
    expect(formatValue({ a: 1 })).toBe('{"a":1}');
    expect(formatValue(3)).toBe("3");
  });
});
