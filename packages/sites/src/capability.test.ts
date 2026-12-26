/** Capability definitions, recordings and detection (ADR 0035): pure, no network. */
import { describe, expect, it } from "vite-plus/test";

import {
  type CapabilityDefinition,
  atLeastEffect,
  checkCapabilityDomains,
  effectFloor,
  parseCapability,
  renderTemplate,
  withInputDefaults,
} from "./capability";
import {
  type Capture,
  type CapturedExchange,
  MASK,
  detectCandidates,
  exchangeForModel,
  inferSchema,
  redactCapture,
  shapeOf,
} from "./capture";
import { commandSchema } from "./protocol";

const http = (over: Partial<CapabilityDefinition> = {}): CapabilityDefinition => ({
  version: 1,
  key: "orders.list",
  name: "List orders",
  effect: "read",
  input: { type: "object", properties: { page: { type: "integer", default: 1 } } },
  output: { type: "array" },
  execution: {
    kind: "http",
    request: {
      method: "GET",
      url: "https://shop.example.com/api/orders",
      query: { page: "{{input.page}}" },
    },
    response: { output: "body.orders" },
  },
  ...over,
});

const exchange = (over: Partial<CapturedExchange>): CapturedExchange => ({
  method: "GET",
  url: "https://shop.example.com/api/orders?page=2",
  status: 200,
  resourceType: "fetch",
  contentType: "application/json",
  requestHeaders: { accept: "application/json" },
  droppedHeaders: [],
  requestBody: null,
  responseBody: JSON.stringify({
    orders: [
      { id: 1, total: 9.5 },
      { id: 2, total: 3 },
    ],
  }),
  truncated: false,
  at: 1,
  ...over,
});

describe("capability definitions", () => {
  it("accepts a plain HTTP read and fills its templates", () => {
    const parsed = parseCapability(http());
    expect(parsed.ok).toBe(true);
    expect(checkCapabilityDomains(http(), ["shop.example.com"])).toEqual([]);
    expect(
      renderTemplate(
        "/items/{{input.id}}?q={{input.q}}",
        { input: { id: "a/b", q: "x y" } },
        { encode: true },
      ).text,
    ).toBe("/items/a%2Fb?q=x%20y");
    expect(renderTemplate("{{input.missing}}", { input: {} }).missing).toEqual(["input.missing"]);
    expect(withInputDefaults(http().input, {})).toEqual({ page: 1 });
  });

  it("keeps URLs on the site: a literal origin on its domains", () => {
    const templated = http({
      execution: {
        kind: "http",
        request: { method: "GET", url: "https://{{input.host}}/api" },
        response: {},
      },
    });
    const parsed = parseCapability(templated);
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.issues[0]!.message).toMatch(/literal/);
    const elsewhere = http({
      execution: {
        kind: "http",
        request: { method: "GET", url: "https://evil.test/api" },
        response: {},
      },
    });
    expect(checkCapabilityDomains(elsewhere, ["shop.example.com"])[0]!.message).toMatch(
      /evil\.test/,
    );
  });

  it("checks effects, prelude references and browser workflows", () => {
    const del = parseCapability(
      http({
        effect: "write",
        execution: {
          kind: "http",
          request: { method: "DELETE", url: "https://shop.example.com/x" },
          response: {},
        },
      }),
    );
    expect(!del.ok && del.issues.some((i) => /destructive/.test(i.message))).toBe(true);
    const noPrelude = parseCapability(
      http({
        execution: {
          kind: "http",
          request: {
            method: "GET",
            url: "https://shop.example.com/x",
            headers: { "x-csrf": "{{prelude.token}}" },
          },
          response: {},
        },
      }),
    );
    expect(!noPrelude.ok && noPrelude.issues[0]!.message).toMatch(/prelude value "token"/);
    const browser = parseCapability({
      ...http(),
      execution: {
        kind: "browser",
        url: "https://shop.example.com/orders",
        steps: [],
        output: "extracted",
      },
    });
    expect(!browser.ok && browser.issues[0]!.message).toMatch(/extract step/);
    const readsValues = parseCapability({
      ...http(),
      execution: {
        kind: "browser",
        url: "https://shop.example.com/orders",
        steps: [
          {
            op: "extract",
            name: "rows",
            fields: [{ name: "v", css: "input", attribute: "value" }],
          },
        ],
        output: "extracted.rows",
      },
    });
    expect(readsValues.ok).toBe(false);
  });

  it("never lets a draft claim less than its request does", () => {
    const post = http({
      execution: {
        kind: "http",
        request: { method: "POST", url: "https://shop.example.com/cart", body: "input" },
        response: {},
      },
    });
    expect(effectFloor(post)).toBe("write");
    expect(atLeastEffect("read", effectFloor(post))).toBe("write");
    const gql = http({
      execution: {
        kind: "http",
        request: {
          method: "POST",
          url: "https://shop.example.com/graphql",
          body: '{"query": "query Orders { orders { id } }"}',
        },
        response: {},
      },
    });
    expect(effectFloor(gql)).toBe("read");
  });
});

describe("recordings", () => {
  it("redacts secret headers, cookie values and secret-looking keys", () => {
    const capture: Capture = {
      exchanges: [
        exchange({
          url: "https://shop.example.com/api/me?token=abc123&q=shoes",
          requestHeaders: {
            authorization: "Bearer xyz",
            "x-csrf-token": "tok",
            accept: "application/json",
          },
          requestBody: JSON.stringify({ password: "hunter22", note: "sid-value-123456" }),
          responseBody: JSON.stringify({ name: "Ann", apiKey: "k-1", nested: { sessionId: "s" } }),
        }),
      ],
      actions: [
        {
          kind: "fill",
          url: "https://shop.example.com/?q=1",
          target: null,
          value: "sid-value-123456",
          key: null,
          at: 1,
        },
      ],
    };
    const clean = redactCapture(capture, ["sid-value-123456"]);
    const e = clean.exchanges[0]!;
    expect(e.requestHeaders).toEqual({ accept: "application/json" });
    expect(e.droppedHeaders).toEqual(expect.arrayContaining(["authorization", "x-csrf-token"]));
    expect(e.url).toContain(`token=${encodeURIComponent(MASK)}`);
    expect(e.url).toContain("q=shoes");
    expect(JSON.parse(e.requestBody!)).toEqual({ password: MASK, note: MASK });
    expect(JSON.parse(e.responseBody!)).toEqual({
      name: "Ann",
      apiKey: MASK,
      nested: { sessionId: MASK },
    });
    expect(clean.actions[0]!.value).toBe(MASK);
  });

  it("shows the model shapes with short samples, never secret values", () => {
    const value = {
      items: [{ title: "A very long product name that goes on", token: "t-secret" }],
    };
    expect(shapeOf(value)).toEqual({ items: [{ title: "string", token: "string" }] });
    const sampled = shapeOf(value, { samples: 2, maxSample: 10 }) as {
      items: Record<string, string>[];
    };
    expect(sampled.items[0]!.title).toBe('string (e.g. "A very lon…")');
    expect(sampled.items[0]!.token).toBe("string");
    const forModel = exchangeForModel(exchange({ requestHeaders: { accept: "application/json" } }));
    expect(forModel).toMatchObject({ method: "GET", headers: ["accept"] });
    expect(JSON.stringify(forModel)).not.toContain("9.5,");
  });

  it("infers a loose output schema", () => {
    expect(
      inferSchema([
        { id: 1, name: "a", tag: null },
        { id: 2, name: "b" },
      ]),
    ).toEqual({
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "number" }, name: { type: "string" }, tag: {} },
        required: ["id", "name"],
      },
    });
  });

  it("detects same-site JSON, GraphQL and form posts, and skips noise", () => {
    const capture: Capture = {
      actions: [],
      exchanges: [
        exchange({}),
        exchange({
          url: "https://shop.example.com/api/orders/8f14e45fceea167a5a36dedd4bea2543",
          responseBody: JSON.stringify({ id: "x", total: 1 }),
        }),
        exchange({ url: "https://cdn.other.test/api/x" }),
        exchange({ url: "https://shop.example.com/collect", responseBody: "{}" }),
        exchange({
          method: "POST",
          url: "https://shop.example.com/graphql",
          requestHeaders: { "content-type": "application/json" },
          requestBody: JSON.stringify({
            operationName: "SearchItems",
            query: "query SearchItems($q: String) { items(q: $q) { id } }",
            variables: { q: "lamp" },
          }),
          responseBody: JSON.stringify({ data: { items: [{ id: "1" }] } }),
        }),
        exchange({
          method: "POST",
          url: "https://shop.example.com/cart/add",
          resourceType: "document",
          contentType: "text/html",
          requestHeaders: { "content-type": "application/x-www-form-urlencoded" },
          requestBody: "sku=123&qty=1",
          responseBody: "<html></html>",
        }),
      ],
    };
    const found = detectCandidates(capture, ["shop.example.com"]);
    const keys = found.map((c) => c.draft.key);
    expect(keys).toEqual(
      expect.arrayContaining(["orders.list", "orders.get", "gql.search_items", "add.create"]),
    );
    expect(found.some((c) => c.label.includes("collect") || c.label.includes("other"))).toBe(false);
    for (const c of found) expect(parseCapability(c.draft).ok, c.label).toBe(true);
    const list = found.find((c) => c.draft.key === "orders.list")!;
    expect(list.effect).toBe("read");
    expect(list.draft.input).toMatchObject({
      properties: { page: { type: "string", default: "2" } },
    });
    const one = found.find((c) => c.draft.key === "orders.get")!;
    expect(one.draft.execution).toMatchObject({
      request: { url: "https://shop.example.com/api/orders/{{input.id}}" },
    });
    expect(found.find((c) => c.kind === "graphql")!.effect).toBe("read");
    expect(found.find((c) => c.kind === "form")!.effect).toBe("write");
  });
});

describe("protocol 2", () => {
  it("validates the new commands", () => {
    expect(
      commandSchema.safeParse({ op: "extract", session: "s1", fields: [{ name: "t", css: "h2" }] })
        .success,
    ).toBe(true);
    expect(
      commandSchema.safeParse({
        op: "extract",
        session: "s1",
        fields: [{ name: "v", attribute: "value" }],
      }).success,
    ).toBe(false);
    expect(commandSchema.safeParse({ op: "record", session: "s1", on: true }).success).toBe(true);
    expect(
      commandSchema.safeParse({
        op: "select",
        session: "s1",
        target: { css: "select" },
        value: "2",
      }).success,
    ).toBe(true);
  });
});
