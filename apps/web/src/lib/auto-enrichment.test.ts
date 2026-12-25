import { describe, expect, it } from "vite-plus/test";

import { autoModeLabel, enrichmentNote, fieldNames } from "./auto-enrichment";

const fields = [
  { key: "title", name: "Title" },
  { key: "year", name: "Year" },
];
const at = "2026-12-13T10:00:00.000Z";

describe("auto modes", () => {
  it("labels each mode, off by default", () => {
    expect(autoModeLabel("single")).toBe("One match");
    expect(autoModeLabel("first")).toBe("Top match");
    expect(autoModeLabel(undefined)).toBe("Off");
  });
});

describe("fieldNames", () => {
  it("uses names and keeps unknown keys", () => {
    expect(fieldNames(["year", "gone"], fields)).toEqual(["Year", "gone"]);
  });
});

describe("enrichmentNote", () => {
  it("lists filled fields by name", () => {
    const note = enrichmentNote(
      { enricherId: "e", name: "Lookup", status: "applied", changed: ["title", "year"], at },
      fields,
    );
    expect(note).toEqual({ tone: "applied", text: "Filled from Lookup: Title, Year" });
  });

  it("says when nothing was filled", () => {
    const note = enrichmentNote(
      { enricherId: "e", name: "Lookup", status: "applied", changed: [], at },
      fields,
    );
    expect(note.text).toBe("Lookup: nothing to fill");
  });

  it("points ambiguous skips at Look up", () => {
    const note = enrichmentNote(
      { enricherId: "e", name: "Lookup", status: "skipped", reason: "2 possible matches", at },
      fields,
    );
    expect(note).toEqual({
      tone: "skipped",
      text: "Lookup: 2 possible matches",
      pick: "use Look up to pick",
    });
  });

  it("keeps other skips plain", () => {
    const note = enrichmentNote(
      { enricherId: "e", name: "Lookup", status: "skipped", reason: "No match found", at },
      fields,
    );
    expect(note).toEqual({ tone: "skipped", text: "Lookup: No match found" });
  });

  it("shows the error", () => {
    const note = enrichmentNote(
      { enricherId: "e", name: "Lookup", status: "failed", reason: "HTTP 500", at },
      fields,
    );
    expect(note).toMatchObject({ tone: "failed", text: "Lookup failed: HTTP 500" });
  });
});
