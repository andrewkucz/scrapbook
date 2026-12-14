import { type FieldDef, fieldDefSchema } from "@scrapbook/fields/defs";
import { describe, expect, it } from "vite-plus/test";

import {
  agentName,
  filterProposals,
  lastUsedLabel,
  mcpClientConfig,
  mcpServerName,
  mcpUrl,
  proposalFormValues,
  proposalPayload,
  proposalRows,
  proposalTypeIds,
} from "./agents";

const field = (key: string, kind: string, extra: Record<string, unknown> = {}): FieldDef =>
  fieldDefSchema.parse({ id: key, key, name: key, kind, ...extra });

const fields = [
  field("title", "text"),
  field("score", "number"),
  field("notes", "longText"),
  field("linked", "relation", {
    options: { targetTypeId: "00000000-0000-4000-8000-000000000001" },
  }),
];

describe("connection", () => {
  it("builds the MCP URL from the origin", () => {
    expect(mcpUrl("http://localhost:3001")).toBe("http://localhost:3001/api/mcp");
    expect(mcpUrl("https://hub.example.com/")).toBe("https://hub.example.com/api/mcp");
  });

  it("names one server entry per workspace", () => {
    expect(mcpServerName("home")).toBe("scrapbook-home");
  });

  it("renders a generic mcpServers config with a bearer header", () => {
    const config = JSON.parse(
      mcpClientConfig({ origin: "https://hub.example.com", workspaceKey: "home", token: "sbm_x" }),
    );
    expect(config).toEqual({
      mcpServers: {
        "scrapbook-home": {
          url: "https://hub.example.com/api/mcp",
          headers: { Authorization: "Bearer sbm_x" },
        },
      },
    });
  });
});

describe("proposals", () => {
  it("names the agent only for agent sources", () => {
    expect(agentName({ kind: "agent", agent: "Research bot" })).toBe("Research bot");
    expect(agentName({ kind: "agent" })).toBe("agent");
    expect(agentName({ kind: "web" })).toBeNull();
    expect(agentName({})).toBeNull();
  });

  it("filters a page to proposals only when asked", () => {
    const items = [{ proposal: null }, { proposal: { kind: "send" } }] as never[];
    expect(filterProposals(items, false)).toHaveLength(2);
    expect(filterProposals(items, true)).toEqual([items[1]]);
  });

  it("collects the distinct types of record proposals", () => {
    const items = [
      { proposal: null },
      { proposal: { kind: "record", typeId: "a" } },
      { proposal: { kind: "send" } },
      { proposal: { kind: "record", typeId: "a" } },
      { proposal: { kind: "record", typeId: "b" } },
    ] as never[];
    expect(proposalTypeIds(items)).toEqual(["a", "b"]);
  });

  it("lists fields with a value or an issue, in field order", () => {
    const { rows, otherIssues } = proposalRows(fields, { score: 4, title: "A", notes: "" }, [
      { field: "notes", message: "Too short" },
      { field: null, message: "Something general" },
      { field: "gone", message: "Unknown" },
    ]);
    expect(rows.map((r) => [r.field.key, r.value, r.issues])).toEqual([
      ["title", "A", []],
      ["score", 4, []],
      ["notes", "", ["Too short"]],
    ]);
    expect(otherIssues).toEqual(["Something general", "gone: Unknown"]);
  });

  it("prefills every field for editing and drops empty values when accepting", () => {
    const values = proposalFormValues(fields, { title: "A" });
    expect(values).toEqual({ title: "A", score: null, notes: null, linked: [] });
    expect(proposalPayload(fields, { ...values, notes: "", score: 0 })).toEqual({
      title: "A",
      score: 0,
    });
  });
});

describe("tokens", () => {
  it("says when a token was last used", () => {
    const now = Date.parse("2026-06-01T12:00:00Z");
    expect(lastUsedLabel(null, now)).toBe("never");
    expect(lastUsedLabel("2026-06-01T11:59:50Z", now)).toBe("just now");
    expect(lastUsedLabel("2026-06-01T11:55:00Z", now)).toBe("5 min ago");
    expect(lastUsedLabel("2026-06-01T09:00:00Z", now)).toBe("3 h ago");
    expect(lastUsedLabel("2026-05-30T12:00:00Z", now)).toBe("2 d ago");
  });
});
