import type { Action } from "@scrapbook/contract";
import { describe, expect, it } from "vite-plus/test";

import {
  credentialOptions,
  describeType,
  filterActions,
  formatDuration,
  groupActions,
  isHttpUrl,
  isPending,
  parseRunStatus,
  parseSpecJson,
  parseRunsSearch,
  pollWhilePending,
  runsListInput,
  schemaProperties,
  shortActionId,
} from "./integrations";

const action = (id: string, extra: Partial<Action> = {}): Action => ({
  id: `openapi:demo:${id}`,
  kind: "openapi",
  provider: "demo",
  title: id,
  effect: "write",
  input: {},
  ...extra,
});

describe("runs", () => {
  it("knows which statuses are still pending", () => {
    expect(["queued", "running", "retrying"].every(isPending)).toBe(true);
    expect(isPending("succeeded")).toBe(false);
    expect(isPending("failed")).toBe(false);
  });

  it("parses a status from the URL", () => {
    expect(parseRunStatus("failed")).toBe("failed");
    expect(parseRunStatus("nope")).toBeUndefined();
    expect(parseRunStatus(undefined)).toBeUndefined();
  });

  it("polls only while a run is pending", () => {
    expect(pollWhilePending(undefined)).toBe(false);
    expect(pollWhilePending([{ status: "succeeded" }, { status: "failed" }])).toBe(false);
    expect(pollWhilePending([{ status: "succeeded" }, { status: "retrying" }])).toBe(2000);
  });

  it("formats durations", () => {
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(820)).toBe("820 ms");
    expect(formatDuration(4210)).toBe("4.2 s");
    expect(formatDuration(42_000)).toBe("42 s");
    expect(formatDuration(185_000)).toBe("3 min 5 s");
    expect(formatDuration(120_000)).toBe("2 min");
  });
});

describe("actions", () => {
  const actions = [
    action("items.delete", { tags: ["items"], http: { method: "DELETE", path: "/items/{id}" } }),
    action("items.create", {
      tags: ["items"],
      http: { method: "POST", path: "/items" },
      description: "Import from a link",
    }),
    action("items.list", { tags: ["items"], http: { method: "GET", path: "/items" } }),
    action("ping"),
    action("auth.me", { tags: ["auth"], http: { method: "GET", path: "/me" } }),
  ];

  it("filters on every term across id, title, description, method, path and tags", () => {
    expect(filterActions(actions, "").length).toBe(5);
    expect(filterActions(actions, "  items  POST ").map((a) => a.title)).toEqual(["items.create"]);
    expect(filterActions(actions, "link").map((a) => a.title)).toEqual(["items.create"]);
    expect(filterActions(actions, "nothing")).toEqual([]);
  });

  it("groups by first tag, untagged last, and sorts by path then method", () => {
    const groups = groupActions(actions);
    expect(groups.map((g) => g.tag)).toEqual(["auth", "items", "Other"]);
    expect(groups[1]!.actions.map((a) => a.title)).toEqual([
      "items.list",
      "items.create",
      "items.delete",
    ]);
  });

  it("shortens action ids", () => {
    expect(shortActionId("openapi:demo:items.create")).toBe("items.create");
    expect(shortActionId("openapi:demo:a:b")).toBe("a:b");
    expect(shortActionId("plain")).toBe("plain");
  });
});

describe("schema summaries", () => {
  it("describes types", () => {
    expect(describeType({ type: "string", format: "uuid" })).toBe("string (uuid)");
    expect(describeType({ type: "array", items: { type: "string" } })).toBe("string[]");
    expect(describeType({ anyOf: [{ type: "string" }, { type: "null" }] })).toBe("string | null");
    expect(
      describeType({ type: "array", items: { anyOf: [{ type: "string" }, { type: "number" }] } }),
    ).toBe("(string | number)[]");
    expect(describeType({ enum: ["a", "b"] })).toBe('"a" | "b"');
    expect(describeType({ properties: {} })).toBe("object");
    expect(describeType(undefined)).toBe("any");
    expect(describeType({ type: ["string", "null"] })).toBe("string | null");
  });

  it("lists properties, required first, with nested objects", () => {
    const props = schemaProperties({
      type: "object",
      required: ["url"],
      properties: {
        note: { type: "string", description: "Free text" },
        url: { type: "string", format: "uri" },
        tags: {
          type: "array",
          items: { type: "object", required: ["name"], properties: { name: { type: "string" } } },
        },
      },
    });
    expect(props.map((p) => [p.name, p.type, p.required])).toEqual([
      ["url", "string (uri)", true],
      ["note", "string", false],
      ["tags", "object[]", false],
    ]);
    expect(props[1]!.description).toBe("Free text");
    expect(props[2]!.children).toEqual([
      { name: "name", type: "string", required: true, description: undefined, children: [] },
    ]);
    expect(schemaProperties({ type: "string" })).toEqual([]);
  });
});

describe("parseSpecJson", () => {
  it("accepts an OpenAPI object", () => {
    const r = parseSpecJson('{"openapi":"3.1.0","paths":{}}');
    expect(r.ok && r.spec.openapi).toBe("3.1.0");
  });

  it("explains what's wrong", () => {
    expect(parseSpecJson("  ")).toEqual({ ok: false, error: "Paste the spec's JSON" });
    const bad = parseSpecJson("{oops");
    expect(bad.ok).toBe(false);
    expect(parseSpecJson("[1]")).toEqual({ ok: false, error: "The spec must be a JSON object" });
    expect(parseSpecJson('{"paths":{}}').ok).toBe(false);
    expect(parseSpecJson('{"swagger":"2.0"}').ok).toBe(true);
  });
});

describe("isHttpUrl", () => {
  it("accepts absolute http(s) URLs only", () => {
    expect(isHttpUrl("https://example.com/a")).toBe(true);
    expect(isHttpUrl("http://localhost:9")).toBe(true);
    expect(isHttpUrl("example.com")).toBe(false);
    expect(isHttpUrl("ftp://example.com")).toBe(false);
  });
});

describe("credentialOptions", () => {
  it("offers the spec's schemes first, then bearer, basic and a custom API key", () => {
    const options = credentialOptions([
      { name: "key", credential: { type: "apiKey", in: "header", name: "x-api-key" } },
      { name: "token", credential: { type: "bearer" } },
      { name: "weird", credential: null },
      { name: "oauth", credential: { type: "oauth2", scopes: ["read"] } },
    ]);
    expect(options.map((o) => o.id)).toEqual([
      "scheme:key",
      "scheme:token",
      "scheme:oauth",
      "basic",
      "apiKey",
    ]);
    expect(options[0]).toMatchObject({
      type: "apiKey",
      in: "header",
      name: "x-api-key",
      fixed: true,
    });
    expect(options.at(-1)).toMatchObject({ type: "apiKey", fixed: false });
  });

  it("still offers generic options when the spec declares none", () => {
    expect(credentialOptions([]).map((o) => o.type)).toEqual(["bearer", "basic", "apiKey"]);
  });

  it("offers an HMAC signing secret first for webhooks", () => {
    expect(credentialOptions([], "webhook").map((o) => o.type)).toEqual([
      "hmac",
      "bearer",
      "basic",
      "apiKey",
    ]);
  });
});

describe("runs search params", () => {
  it("keeps only valid filters", () => {
    const id = "01a27156-cef5-74fb-9fd4-d67ddf85a4f3";
    expect(
      parseRunsSearch({ status: "failed", destinationId: id, provider: "demo", page: "2" }),
    ).toEqual({
      status: "failed",
      destinationId: id,
      provider: "demo",
      page: 2,
    });
    expect(parseRunsSearch({ status: "bad", destinationId: "x", provider: "", page: "0" })).toEqual(
      {
        status: undefined,
        destinationId: undefined,
        provider: undefined,
        page: undefined,
      },
    );
  });

  it("maps to a runs.list input", () => {
    expect(runsListInput({ status: "queued", page: 3 })).toEqual({
      status: "queued",
      destinationId: undefined,
      provider: undefined,
      limit: 50,
      offset: 150,
    });
  });
});
