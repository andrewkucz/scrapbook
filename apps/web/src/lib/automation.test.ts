import { describe, expect, it } from "vite-plus/test";

import {
  HMAC_MIN_LENGTH,
  curlProblem,
  curlVariables,
  firesLabel,
  generateSecret,
  hmacSecretProblem,
  lastFiredLabel,
  parseTriggersNewSearch,
  runOrigin,
  sortTriggers,
  webhookActionId,
} from "./automation";

const ID = "6f1c2a40-8a4e-4c5b-9d7e-1f2a3b4c5d6e";

describe("webhook connectors", () => {
  it("names the single send action", () => {
    expect(webhookActionId("n8n")).toBe("webhook:n8n:send");
  });
});

describe("HMAC secrets", () => {
  it("generates hex from the random bytes", () => {
    const secret = generateSecret(4, (a) => a.fill(0xab).map((_, i) => i * 17));
    expect(secret).toBe("00112233");
  });

  it("generates 64 hex characters by default, long enough for the API", () => {
    const secret = generateSecret();
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(secret.length).toBeGreaterThanOrEqual(HMAC_MIN_LENGTH);
    expect(generateSecret()).not.toBe(secret);
  });

  it("explains a secret that's too short", () => {
    expect(hmacSecretProblem("")).toBeNull();
    expect(hmacSecretProblem("short")).toBe("At least 16 characters (5 so far).");
    expect(hmacSecretProblem("x".repeat(16))).toBeNull();
  });
});

describe("triggers", () => {
  it("reads a type id from the search params", () => {
    expect(parseTriggersNewSearch({ typeId: ID })).toEqual({ typeId: ID });
    expect(parseTriggersNewSearch({ typeId: "nope" })).toEqual({ typeId: undefined });
    expect(parseTriggersNewSearch({})).toEqual({ typeId: undefined });
  });

  it("labels fire counts", () => {
    expect(firesLabel({ fires: 0 })).toBe("0 fires");
    expect(firesLabel({ fires: 1 })).toBe("1 fire");
    expect(firesLabel({ fires: 12 })).toBe("12 fires");
  });

  it("says when a trigger last fired", () => {
    const now = Date.parse("2026-12-13T12:00:00Z");
    expect(lastFiredLabel(null, now)).toBe("never");
    expect(lastFiredLabel("2026-12-13T11:59:50Z", now)).toBe("just now");
    expect(lastFiredLabel("2026-12-13T11:55:00Z", now)).toBe("5 min ago");
    expect(lastFiredLabel("2026-12-10T12:00:00Z", now)).toBe("3 d ago");
    expect(lastFiredLabel("2026-10-01T12:00:00Z", now)).not.toMatch(/ago/);
  });

  it("sorts by type, then name", () => {
    const sorted = sortTriggers([
      { name: "b", typeName: "Notes" },
      { name: "Item 10", typeName: "Lists" },
      { name: "Item 2", typeName: "Lists" },
      { name: "a", typeName: null },
    ]);
    expect(sorted.map((t) => t.name)).toEqual(["a", "Item 2", "Item 10", "b"]);
  });
});

describe("copy as curl", () => {
  it("has no problem when there's a command", () => {
    expect(curlProblem({ curl: "curl -X POST 'https://x'", issues: [] })).toBeNull();
  });

  it("explains a missing command from the issues", () => {
    expect(
      curlProblem({
        curl: null,
        issues: [
          { path: "title", message: "Required" },
          { path: "", message: "Mapping failed" },
        ],
      }),
    ).toBe("title: Required\nMapping failed");
    expect(curlProblem({ curl: null, issues: [] })).toBe("The request couldn't be built.");
  });

  it("lists the shell variables a command needs", () => {
    const curl = [
      "curl -X POST 'https://hooks.example.com/x'",
      '  -H "x-scrapbook-signature: sha256=$SIGNATURE"',
      '  -H "authorization: Bearer $TOKEN"',
      '  -H "x-again: $TOKEN"',
      '  --data-raw \'{"note":"$HOME is $5"}\'',
    ].join(" \\\n");
    expect(curlVariables(curl)).toEqual(["$SIGNATURE", "$TOKEN"]);
    expect(curlVariables("curl https://example.com")).toEqual([]);
  });
});

describe("run origin", () => {
  it("is null for sends a person started", () => {
    expect(runOrigin({ kind: "record" })).toBeNull();
    expect(runOrigin({ kind: "url", url: "https://example.com", via: null })).toBeNull();
  });

  it("links an inbox decision", () => {
    expect(runOrigin({ kind: "url", via: { kind: "inbox", id: ID, name: "Articles" } })).toEqual({
      kind: "inbox",
      label: "via inbox: Articles",
      to: "/inbox/$itemId",
      params: { itemId: ID },
    });
  });

  it("links a trigger, even without a name", () => {
    expect(runOrigin({ kind: "record", via: { kind: "trigger", id: ID, name: null } })).toEqual({
      kind: "trigger",
      label: "via trigger: deleted trigger",
      to: "/triggers/$triggerId",
      params: { triggerId: ID },
    });
  });

  it("links a digest", () => {
    expect(runOrigin({ kind: "digest", via: { kind: "digest", id: ID, name: "Morning" } })).toEqual(
      {
        kind: "digest",
        label: "Digest: Morning",
        to: "/digests/$digestId",
        params: { digestId: ID },
      },
    );
  });
});
