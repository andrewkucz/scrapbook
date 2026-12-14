import { describe, expect, it } from "vite-plus/test";

import {
  MAX_IMPORT_BYTES,
  countActions,
  csvTable,
  exportCountsLabel,
  formatBytes,
  headerRowsFrom,
  headersFromRows,
  importFileProblem,
  importFormatLabel,
  importerUpdateInput,
  providerFromUrl,
  sourceUrlProblem,
  importRunSummary,
  isTransferPending,
  moveColumn,
  parseColumns,
  parseJsonContent,
  parseKeep,
} from "./transfer";

describe("import files", () => {
  it("accepts a file within the limit", () => {
    expect(importFileProblem({ name: "a.csv", size: 120 })).toBeNull();
  });
  it("rejects empty and oversized files", () => {
    expect(importFileProblem({ name: "a.csv", size: 0 })).toBe("a.csv is empty.");
    expect(importFileProblem({ name: "big.csv", size: MAX_IMPORT_BYTES + 1 })).toBe(
      "big.csv is 5.0 MB; the limit is 5.0 MB.",
    );
  });
});

describe("importer sources", () => {
  it("checks the source URL", () => {
    expect(sourceUrlProblem("")).toBe("Enter the URL to fetch.");
    expect(sourceUrlProblem("not a url")).toBe("Not a URL.");
    expect(sourceUrlProblem("ftp://example.com/a")).toBe("Only http and https URLs.");
    expect(sourceUrlProblem(" http://127.0.0.1:8080/items ")).toBeNull();
    expect(sourceUrlProblem("https://api.example.com/v1/items?page=1")).toBeNull();
  });
  it("derives a provider from the host", () => {
    expect(providerFromUrl("https://www.Example.com/x")).toBe("example.com");
    expect(providerFromUrl("https://api.example.com/x")).toBe("api.example.com");
    expect(providerFromUrl("http://127.0.0.1:9000/a")).toBe("127.0.0.1");
    expect(providerFromUrl("nope")).toBeNull();
  });
  it("turns header rows into a record and back", () => {
    expect(headersFromRows([])).toBeUndefined();
    expect(headersFromRows([{ key: " ", value: "x" }])).toBeUndefined();
    expect(
      headersFromRows([
        { key: " Accept ", value: "application/json" },
        { key: "", value: "dropped" },
        { key: "X-Page", value: "" },
      ]),
    ).toEqual({ Accept: "application/json", "X-Page": "" });
    expect(headerRowsFrom({ Accept: "application/json" })).toEqual([
      { key: "Accept", value: "application/json" },
    ]);
    expect(headerRowsFrom(null)).toEqual([]);
  });
  it("labels formats", () => {
    expect(importFormatLabel("csv")).toBe("CSV");
    expect(importFormatLabel("json")).toBe("JSON");
    expect(importFormatLabel("api")).toBe("API");
  });
  it("builds the full update input with a patch", () => {
    const importer = {
      id: "00000000-0000-4000-8000-000000000001",
      name: "Feed",
      typeId: "00000000-0000-4000-8000-000000000002",
      typeName: "Things",
      format: "api",
      rows: "data.items",
      source: { url: "https://example.com/a", headers: { Accept: "application/json" } },
      accountId: null,
      schedule: "off",
      mapping: '{"title": row.title}',
      matchField: "id",
      lastRun: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
    } as const;
    expect(importerUpdateInput(importer, { schedule: "daily" })).toEqual({
      id: importer.id,
      name: "Feed",
      typeId: importer.typeId,
      format: "api",
      mapping: '{"title": row.title}',
      matchField: "id",
      rows: "data.items",
      source: importer.source,
      accountId: null,
      schedule: "daily",
    });
  });
});

describe("formatBytes", () => {
  it("scales units", () => {
    expect(formatBytes(820)).toBe("820 B");
    expect(formatBytes(4200)).toBe("4.2 KB");
    expect(formatBytes(31_000_000)).toBe("31 MB");
    expect(formatBytes(null)).toBe("—");
  });
});

describe("import runs", () => {
  it("knows which states are still pending", () => {
    expect(isTransferPending("queued")).toBe(true);
    expect(isTransferPending("running")).toBe(true);
    expect(isTransferPending("done")).toBe(false);
    expect(isTransferPending("failed")).toBe(false);
  });
  it("summarizes non-zero counts", () => {
    expect(importRunSummary({ created: 3, updated: 1, unchanged: 0, failed: 0, invalid: 2 })).toBe(
      "3 created · 1 updated · 2 need fixing",
    );
    expect(importRunSummary({ created: 0, updated: 0, unchanged: 0, failed: 0, invalid: 0 })).toBe(
      "nothing yet",
    );
  });
  it("counts preview actions", () => {
    expect(
      countActions([{ action: "create" }, { action: "create" }, { action: "unchanged" }]),
    ).toEqual({ create: 2, update: 0, unchanged: 1, error: 0 });
  });
});

describe("exporter columns", () => {
  it("parses lines or commas, trimmed and unique", () => {
    expect(parseColumns("Title\n Author ,ISBN\n\nTitle")).toEqual(["Title", "Author", "ISBN"]);
  });
  it("moves a column and ignores moves past the ends", () => {
    expect(moveColumn(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
    expect(moveColumn(["a", "b", "c"], 1, 1)).toEqual(["a", "c", "b"]);
    expect(moveColumn(["a", "b"], 0, -1)).toEqual(["a", "b"]);
  });
});

describe("rendered exports", () => {
  it("splits CSV into headers and rows", () => {
    expect(csvTable('Title,Note\r\nOne,"a, b"\r\nTwo,"say ""hi"""\r\n')).toEqual({
      headers: ["Title", "Note"],
      rows: [
        ["One", "a, b"],
        ["Two", 'say "hi"'],
      ],
    });
    expect(csvTable("")).toEqual({ headers: [], rows: [] });
  });
  it("parses JSON content, else keeps the text", () => {
    expect(parseJsonContent('[{"a":1}]')).toEqual([{ a: 1 }]);
    expect(parseJsonContent("nope")).toBe("nope");
  });
});

describe("workspace exports", () => {
  it("labels counts", () => {
    expect(exportCountsLabel({ types: 2, alpha: 3, beta: 1, records: 4 })).toBe(
      "4 records · 2 types",
    );
    expect(exportCountsLabel({ alpha: 1 })).toBe("1 record");
  });
  it("parses keep", () => {
    expect(parseKeep("7")).toBe(7);
    expect(parseKeep("0")).toBeNull();
    expect(parseKeep("101")).toBeNull();
    expect(parseKeep("2.5")).toBeNull();
    expect(parseKeep("")).toBeNull();
  });
});
