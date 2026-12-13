import { readFileSync } from "node:fs";

import { describe, expect, it } from "vite-plus/test";

import type { ActionContext, Credential } from "./index";
import { MappingError, compileMapping, evaluateMapping, suggestMapping } from "./mapping";
import {
  OpenApiProvider,
  OpenApiSpecError,
  deref,
  inspectOpenApiSpec,
  securitySchemesOf,
} from "./openapi";
import { validateActionInput } from "./validate";

// Saved copy of Recitree's spec: tests never call the live API.
const spec = JSON.parse(
  readFileSync(new URL("./fixtures/recitree-openapi.json", import.meta.url), "utf8"),
) as Record<string, unknown>;

const IMPORT_URL = "openapi:recitree:recipes.importUrl";

type Call = { url: string; method: string; headers: Headers; body: unknown };

function mockFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const call: Call = {
      url: input instanceof Request ? input.url : String(input as string | URL),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { fn, calls };
}

function ctx(credential: Credential = { type: "none" }): ActionContext & { lines: string[] } {
  const lines: string[] = [];
  return {
    credential,
    idempotencyKey: "job-1",
    signal: new AbortController().signal,
    state: { get: async () => null, put: async () => {} },
    log: (m) => lines.push(m),
    lines,
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("OpenAPI spec → actions", () => {
  const provider = new OpenApiProvider({ provider: "recitree", spec });

  it("reads basic info and rejects non-OpenAPI documents", () => {
    expect(inspectOpenApiSpec(spec)).toMatchObject({
      title: "Recitree API",
      serverUrl: "https://recitree.akucz.com/api",
    });
    expect(() => inspectOpenApiSpec({ swagger: "2.0", paths: {} })).toThrow(OpenApiSpecError);
    expect(() => inspectOpenApiSpec("nope")).toThrow(OpenApiSpecError);
  });

  it("lists one action per operation, with effects", async () => {
    const actions = await provider.list();
    expect(actions.length).toBeGreaterThan(50);
    const byId = new Map(actions.map((a) => [a.id, a]));
    expect(byId.get(IMPORT_URL)).toMatchObject({
      kind: "openapi",
      provider: "recitree",
      title: "Import a recipe from a web page",
      effect: "write",
      http: { method: "POST", path: "/recipes/import-url" },
    });
    expect(byId.get("openapi:recitree:recipes.list")?.effect).toBe("read");
    expect(byId.get("openapi:recitree:recipes.delete")?.effect).toBe("destructive");
  });

  it("merges params and body into one input schema with $refs resolved", () => {
    const importUrl = provider.get(IMPORT_URL)!;
    expect(importUrl.input).toMatchObject({
      type: "object",
      required: ["url"],
      properties: { url: { type: "string", format: "uri" } },
    });
    const replace = provider.get("openapi:recitree:recipes.replace")!;
    expect(replace.input.required).toContain("id");
    expect(JSON.stringify(replace.input)).not.toContain("$ref");
    expect(JSON.stringify(importUrl.output)).not.toContain("$ref");
  });

  it("finds the security schemes accounts can satisfy", () => {
    const schemes = securitySchemesOf(spec);
    expect(schemes.find((s) => s.name === "apiKey")?.credential).toEqual({
      type: "apiKey",
      in: "header",
      name: "x-api-key",
    });
    // Cookie auth can't come from an account.
    expect(schemes.find((s) => s.name === "sessionCookie")?.credential).toBeNull();
  });

  it("resolves refs without looping on cycles", () => {
    const root = { a: { $ref: "#/b" }, b: { next: { $ref: "#/b" } } };
    expect(deref(root.a, root)).toEqual({ next: {} });
  });
});

describe("invoking an OpenAPI action", () => {
  const apiKey: Credential = { type: "apiKey", in: "header", name: "x-api-key", value: "k_123" };

  it("sends the body and credential, and returns the created id", async () => {
    const { fn, calls } = mockFetch(() => json(201, { id: "rec-1", name: "Imported" }));
    const provider = new OpenApiProvider({ provider: "recitree", spec, fetch: fn });
    const c = ctx(apiKey);
    const result = await provider.invoke(IMPORT_URL, { url: "https://example.com/x" }, c);
    expect(result).toEqual({
      ok: true,
      output: { id: "rec-1", name: "Imported" },
      ref: { id: "rec-1" },
    });
    expect(calls[0]).toMatchObject({
      url: "https://recitree.akucz.com/api/recipes/import-url",
      method: "POST",
      body: { url: "https://example.com/x" },
    });
    expect(calls[0]!.headers.get("x-api-key")).toBe("k_123");
    expect(c.lines).toEqual(["POST https://recitree.akucz.com/api/recipes/import-url", "→ 201"]);
  });

  it("fills path and query params and honours a base URL override", async () => {
    const { fn, calls } = mockFetch(() => json(200, []));
    const provider = new OpenApiProvider({
      provider: "recitree",
      spec,
      fetch: fn,
      baseUrl: "http://localhost:9999/api/",
    });
    await provider.invoke("openapi:recitree:recipes.get", { id: "a b" }, ctx());
    await provider.invoke("openapi:recitree:recipes.list", { search: "x", folderId: null }, ctx());
    expect(calls.map((c) => c.url)).toEqual([
      "http://localhost:9999/api/recipes/a%20b",
      "http://localhost:9999/api/recipes?search=x",
    ]);
  });

  it("classifies failures as retryable or not", async () => {
    const statuses = [422, 429, 503];
    const { fn } = mockFetch(() => json(statuses.shift()!, { message: "Nope" }));
    const provider = new OpenApiProvider({ provider: "recitree", spec, fetch: fn });
    const input = { url: "https://example.com" };
    expect(await provider.invoke(IMPORT_URL, input, ctx())).toEqual({
      ok: false,
      error: "422 Nope",
      retryable: false,
      status: 422,
    });
    expect(await provider.invoke(IMPORT_URL, input, ctx())).toMatchObject({ retryable: true });
    expect(await provider.invoke(IMPORT_URL, input, ctx())).toMatchObject({ retryable: true });

    const down = new OpenApiProvider({
      provider: "recitree",
      spec,
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    expect(await down.invoke(IMPORT_URL, input, ctx())).toEqual({
      ok: false,
      error: "Request failed: fetch failed",
      retryable: true,
    });
  });

  it("applies bearer, basic and query credentials", async () => {
    const { fn, calls } = mockFetch(() => json(200, {}));
    const provider = new OpenApiProvider({ provider: "recitree", spec, fetch: fn });
    const action = "openapi:recitree:healthCheck";
    await provider.invoke(action, {}, ctx({ type: "bearer", token: "t" }));
    await provider.invoke(action, {}, ctx({ type: "basic", username: "u", password: "p" }));
    await provider.invoke(action, {}, ctx({ type: "apiKey", in: "query", name: "k", value: "v" }));
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer t");
    expect(calls[1]!.headers.get("authorization")).toBe(`Basic ${btoa("u:p")}`);
    expect(calls[2]!.url).toMatch(/\?k=v$/);
  });

  it("resolves a relative server URL against the spec URL", () => {
    const relative = { ...spec, servers: [{ url: "/api/v1" }] };
    expect(new OpenApiProvider({ provider: "x", spec: relative }).baseUrl).toBeNull();
    expect(
      new OpenApiProvider({
        provider: "x",
        spec: relative,
        specUrl: "http://host:3001/api/v1/openapi.json",
      }).baseUrl,
    ).toBe("http://host:3001/api/v1");
  });

  it("fails without retry when a path parameter is missing", async () => {
    const provider = new OpenApiProvider({
      provider: "recitree",
      spec,
      fetch: mockFetch(() => json(200, {})).fn,
    });
    expect(await provider.invoke("openapi:recitree:recipes.get", {}, ctx())).toMatchObject({
      ok: false,
      retryable: false,
    });
  });
});

describe("action input validation", () => {
  const provider = new OpenApiProvider({ provider: "recitree", spec });
  const schema = provider.get(IMPORT_URL)!.input;

  it("accepts valid input and explains invalid input", () => {
    expect(validateActionInput(schema, { url: "https://example.com" })).toEqual([]);
    expect(validateActionInput(schema, {})).toEqual([{ path: "url", message: "is required" }]);
    expect(validateActionInput(schema, { url: "not a url" })[0]?.path).toBe("url");
  });
});

describe("JSONata mappings", () => {
  it("maps a context into an action input", async () => {
    const context = { url: "https://example.com", record: { title: "T", data: { n: 2 } } };
    expect(await evaluateMapping(`{"url": url, "note": record.title & "!"}`, context)).toEqual({
      url: "https://example.com",
      note: "T!",
    });
    expect(await evaluateMapping("record.data.missing", context)).toBeNull();
    expect(await evaluateMapping("[1,2][$ > 1]", {})).toEqual(2);
  });

  it("reports syntax errors with a position", () => {
    try {
      compileMapping(`{"url": }`);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(MappingError);
      expect((e as MappingError).position).toBeTypeOf("number");
    }
  });

  it("suggests a mapping from the input schema", () => {
    const provider = new OpenApiProvider({ provider: "recitree", spec });
    expect(suggestMapping(provider.get(IMPORT_URL)!.input)).toBe(`{\n  "url": url\n}`);
    expect(suggestMapping({ type: "object", required: ["name"], properties: { name: {} } })).toBe(
      `{\n  "name": null\n}`,
    );
  });
});
