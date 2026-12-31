/**
 * Phase 8: CSV importers (re-runnable with a match field), exporters (another app's import
 * CSV) and whole-workspace exports.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createTestDb } from "@scrapbook/db/testing";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { parseCsv, parseCsvRows, toCsv } from "./csv";
import { EXPORT_TEMPLATES, createExporter, previewExport, runExporter } from "./exporters";
import {
  createImporter,
  getImporter,
  inspectImportFile,
  listImportRuns,
  previewImport,
  startImport,
} from "./importers";
import { listRecords } from "./records";
import { WorkspaceScope } from "./scope";
import { createTestUser } from "./test-helpers";
import { createType } from "./types";
import {
  exportFileForOwner,
  listWorkspaceExports,
  recordMarkdown,
  startWorkspaceExport,
} from "./workspace-export";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
let exportDir: string;
afterAll(async () => {
  await db.$client.end();
  if (exportDir) await rm(exportDir, { recursive: true, force: true });
});

const FILE = [
  "Title,Author,Shelf,My Rating,Date Read,Ref",
  'Alpha,"Doe, Jane",Read,4,2024/03/05,id-1',
  'Beta,"Roe, Rich","Want",,,id-2',
  '"Gamma ""Quoted""",Poe,Reading,5,2025-01-02,id-3',
  "",
].join("\r\n");

describe("csv", () => {
  it("parses quotes, delimiters and blank lines, and round-trips", () => {
    expect(parseCsvRows('a;b\n"x;1";2\n\n')).toEqual([
      ["a", "b"],
      ["x;1", "2"],
    ]);
    const t = parseCsv(`﻿${FILE}`);
    expect(t.headers).toEqual(["Title", "Author", "Shelf", "My Rating", "Date Read", "Ref"]);
    expect(t.rows[2]).toMatchObject({ Title: 'Gamma "Quoted"', Author: "Poe" });
    expect(parseCsv("a,a,\n1,2,3").headers).toEqual(["a", "a (2)", "Column 3"]);
    const out = toCsv([{ a: 'x, "y"', b: ["p", "q"] }, { c: 1 }]);
    expect(out).toBe('a,b,c\r\n"x, ""y""","p, q",\r\n,,1\r\n');
    expect(parseCsv(out).rows[0]).toEqual({ a: 'x, "y"', b: "p, q", c: "" });
  });
});

describe("transfer", () => {
  let scope: WorkspaceScope;
  let typeId: string;
  let userId: string;

  beforeAll(async () => {
    exportDir = await mkdtemp(path.join(tmpdir(), "sb-exports-"));
    const user = await createTestUser(db);
    userId = user.id;
    const ws = await createWorkspace(db, user.id, { key: "transfer_main", name: "Transfer" });
    scope = new WorkspaceScope(db, ws.id);
    const type = await createType(scope, ws, {
      name: "Reads",
      fields: [
        { key: "title", name: "Title", kind: "text", options: {} },
        { key: "author", name: "Author", kind: "text", options: {} },
        {
          key: "status",
          name: "Shelf",
          kind: "status",
          options: {
            choices: [
              { key: "want", label: "Want" },
              { key: "reading", label: "Reading" },
              { key: "read", label: "Read" },
            ],
          },
        },
        { key: "rating", name: "My rating", kind: "rating", options: { max: 5 } },
        { key: "finished", name: "Date read", kind: "date", options: {} },
        { key: "ref", name: "Ref", kind: "externalRef", options: { provider: "source" } },
        { key: "notes", name: "Notes", kind: "longText", options: {} },
      ],
    });
    typeId = type.id;
  });

  it("suggests a mapping from headers and previews without writing", async () => {
    const info = await inspectImportFile(scope, { typeId, file: FILE });
    expect(info.rows).toBe(3);
    expect(info.suggestedMapping).toBe(
      [
        "{",
        '  "title": row.Title,',
        '  "author": row.Author,',
        '  "status": row.Shelf,',
        '  "rating": row.`My Rating`,',
        '  "finished": row.`Date Read`,',
        '  "ref": row.Ref',
        "}",
      ].join("\n"),
    );
    expect(info.suggestedMatchField).toBe("ref");

    const preview = await previewImport(scope, {
      typeId,
      mapping: info.suggestedMapping,
      matchField: "ref",
      file: FILE,
    });
    expect(preview.total).toBe(3);
    expect(preview.rows[0]).toMatchObject({
      action: "create",
      data: {
        title: "Alpha",
        author: "Doe, Jane",
        status: "read",
        rating: 4,
        finished: "2024-03-05",
        ref: { provider: "source", id: "id-1" },
      },
      issues: [],
    });
    expect(preview.rows[1]?.data).toEqual({
      title: "Beta",
      author: "Roe, Rich",
      status: "want",
      ref: { provider: "source", id: "id-2" },
    });
    expect((await listRecords(scope, { typeId })).total).toBe(0);
  });

  it("imports, then re-runs as updates and no-ops", async () => {
    const info = await inspectImportFile(scope, { typeId, file: FILE });
    const importer = await createImporter(scope, {
      name: "Reading log",
      typeId,
      mapping: info.suggestedMapping,
      matchField: "ref",
    });
    const first = await startImport(scope, { id: importer.id, file: FILE, filename: "a.csv" }, {});
    expect(first).toMatchObject({ status: "done", total: 3, created: 3, updated: 0, failed: 0 });

    const changed = `${FILE.replace("Want", "Reading")}Delta,"",Nope,9,not a date,id-4\r\n`;
    const second = await startImport(scope, { id: importer.id, file: changed }, {});
    expect(second).toMatchObject({ created: 1, updated: 1, unchanged: 2, invalid: 1 });

    const all = await listRecords(scope, { typeId, sort: "_title", dir: "asc", limit: 10 });
    expect(all.total).toBe(4);
    expect(all.items.find((r) => r.title === "Beta")?.data.status).toBe("reading");
    const delta = all.items.find((r) => r.title === "Delta");
    expect(delta?.valid).toBe(false);
    expect(delta?.data).toMatchObject({ status: "Nope", rating: 9, finished: "not a date" });

    expect((await listImportRuns(scope, importer.id)).map((r) => r.created)).toEqual([1, 3]);
    expect((await getImporter(scope, importer.id)).lastRun?.id).toBe(second.id);

    await expect(
      createImporter(scope, { name: "x", typeId, mapping: "{ nope", matchField: null }),
    ).rejects.toThrow(/JSONata/);
  });

  it("exports with a template-style mapping, a filter and fixed columns", async () => {
    const template = EXPORT_TEMPLATES.find((t) => t.key === "goodreads_import_csv")!;
    const exporter = await createExporter(scope, {
      name: "Shelf export",
      typeId,
      format: "csv",
      mapping: template.mapping.replaceAll("record.data.isbn", "record.data.ref"),
      filter: 'record.data.status = "read"',
      columns: template.columns,
    });
    const file = await runExporter(scope, exporter.id);
    expect(file.count).toBe(1);
    expect(file.filename).toMatch(/^Shelf-export-\d{4}-\d{2}-\d{2}\.csv$/);
    const rows = parseCsv(file.content).rows;
    expect(rows).toEqual([
      expect.objectContaining({
        Title: "Alpha",
        Author: "Doe, Jane",
        ISBN: "id-1",
        "My Rating": "4",
        "Exclusive Shelf": "read",
        "Date Read": "2024/03/05",
      }),
    ]);

    const json = await previewExport(scope, {
      typeId,
      format: "json",
      mapping: '{"t": record.title, "n": $count($keys(record.data))}',
      limit: 2,
    });
    expect(JSON.parse(json.content)).toHaveLength(2);
    expect(json.contentType).toBe("application/json");

    const broken = await previewExport(scope, { typeId, mapping: "$error('boom')" });
    expect(broken.count).toBe(0);
    expect(broken.errors[0]?.message).toMatch(/boom/);
  });

  it("exports the whole workspace as JSON, CSV and Markdown", async () => {
    const started = await startWorkspaceExport(scope, { exportDir, filesDir: exportDir });
    expect(started.status).toBe("done");
    expect(started.counts).toMatchObject({ types: 1, reads: 4, records: 4 });
    expect(started.downloadPath).toBe(`/api/exports/${started.id}`);
    expect((await listWorkspaceExports(scope))[0]?.id).toBe(started.id);

    const file = await exportFileForOwner(db, userId, started.id, exportDir);
    expect(await exportFileForOwner(db, "someone-else", started.id, exportDir)).toBeNull();
    const zip = unzipSync(new Uint8Array(await readFile(file!.path)));
    const names = Object.keys(zip).toSorted();
    expect(names).toContain("workspace.json");
    expect(names).toContain("csv/reads.csv");
    expect(names).toContain("markdown/reads/Alpha.md");

    const ws = JSON.parse(strFromU8(zip["workspace.json"]!)) as {
      records: unknown[];
      importers: unknown[];
      exporters: unknown[];
    };
    expect(ws.records).toHaveLength(4);
    expect(ws.importers).toHaveLength(2 - 1);
    expect(ws.exporters).toHaveLength(1);
    const csv = parseCsv(strFromU8(zip["csv/reads.csv"]!));
    expect(csv.rows.find((r) => r._title === "Alpha")).toMatchObject({
      status: "Read",
      ref: "id-1",
      finished: "2024-03-05",
    });
    expect(strFromU8(zip["markdown/reads/Alpha.md"]!)).toContain('status: "read"');
  });

  it("renders Markdown notes with front matter and long text as sections", () => {
    const md = recordMarkdown(
      {
        id: "r1",
        title: "Note",
        data: { tags: ["a", "b"], body: "Line one\n\nLine two", at: { lat: 1, lng: 2 } },
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      [
        { id: "1", key: "tags", name: "Tags", kind: "multiSelect", options: { choices: [] } },
        { id: "2", key: "body", name: "Body", kind: "longText", options: {} },
        { id: "3", key: "at", name: "At", kind: "geo", options: {} },
        {
          id: "4",
          key: "rel",
          name: "Rel",
          kind: "relation",
          options: { targetTypeId: "00000000-0000-7000-8000-000000000000", multiple: true },
        },
      ],
      { rel: [{ title: "Other note" }] },
    );
    expect(md).toBe(
      [
        "---",
        'id: "r1"',
        'created: "2026-01-01T00:00:00.000Z"',
        "tags: ",
        '  - "a"',
        '  - "b"',
        "at: ",
        '  "lat": 1',
        '  "lng": 2',
        "rel: ",
        '  - "[[Other note]]"',
        "---",
        "",
        "# Note",
        "",
        "## Body",
        "",
        "Line one",
        "",
        "Line two",
        "",
      ].join("\n"),
    );
  });
});
