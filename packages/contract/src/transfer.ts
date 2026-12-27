/**
 * Moving data in and out (ADR 0023): re-runnable CSV importers, exporters that render a type
 * as another app's file (e.g. its import CSV), and whole-workspace exports.
 */
import { oc } from "@orpc/contract";
import { z } from "zod";

// ---------- Importers ----------

export const importRunSchema = z.object({
  id: z.uuid(),
  importerId: z.uuid(),
  filename: z.string().nullable(),
  status: z.enum(["queued", "running", "done", "failed"]),
  total: z.number().int(),
  created: z.number().int(),
  updated: z.number().int(),
  unchanged: z.number().int(),
  failed: z.number().int(),
  /** Saved, but with validation issues (lenient). */
  invalid: z.number().int(),
  /** The first problems, by 1-based data row. */
  errors: z.array(z.object({ row: z.number().int(), message: z.string() })),
  error: z.string().nullable(),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
});
export type ImportRun = z.infer<typeof importRunSchema>;

export const importFormatSchema = z.enum(["csv", "json", "api", "site"]);
export const importScheduleSchema = z.enum(["off", "hourly", "daily"]);
export const importSourceSchema = z.object({
  /** `api`: the URL fetched on each run. */
  url: z
    .url({ protocol: /^https?$/ })
    .max(2_000)
    .optional(),
  headers: z.record(z.string(), z.string().max(2_000)).optional(),
  /** `site` (ADR 0038): the linked website's key and the read capability run on each run. */
  site: z.string().min(1).max(60).optional(),
  capability: z.string().min(1).max(80).optional(),
  /** The capability's input. */
  input: z.record(z.string(), z.unknown()).optional(),
});

export const importerSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  typeId: z.uuid(),
  typeName: z.string().nullable(),
  /**
   * `csv` and `json` import an uploaded file; `api` fetches `source.url` on each run; `site`
   * runs a linked website's read capability in Scrape Weaver (`source.site`, `source.capability`)
   * as the account's connection.
   */
  format: importFormatSchema,
  /**
   * JSON and API: JSONata selecting the rows (an array of objects) from the document, e.g.
   * `results` or `data.items`. Empty: the document itself, or its only array of objects.
   */
  rows: z.string().nullable(),
  source: importSourceSchema.nullable(),
  accountId: z.uuid().nullable(),
  /** API importers can re-run on their own. */
  schedule: importScheduleSchema,
  /**
   * JSONata over `{row, index, file}` → record data keyed by field key. `row` maps column
   * headers to cell text, e.g. `{"title": row.Title, "rating": row.\`My Rating\`}`. Text is
   * converted to each field's kind (dates, numbers, choices by label).
   */
  mapping: z.string(),
  /** Field key that identifies a row's record across runs; re-runs update instead of adding. */
  matchField: z.string().nullable(),
  lastRun: importRunSchema.nullable(),
  updatedAt: z.iso.datetime(),
});
export type Importer = z.infer<typeof importerSchema>;

const importerInput = z.object({
  name: z.string().min(1).max(200),
  typeId: z.uuid(),
  format: importFormatSchema.default("csv"),
  mapping: z.string().min(1).max(20_000),
  matchField: z.string().max(60).nullish(),
  rows: z.string().max(2_000).nullish(),
  source: importSourceSchema.nullish(),
  accountId: z.uuid().nullish(),
  schedule: importScheduleSchema.default("off"),
});

/** CSV or JSON text; 5 MB at most. */
const fileInput = z.string().min(1).max(5_000_000);

/** What `inspect` and `preview` read: a file, or (API) the source fetched now. */
const sourceInput = z.object({
  format: importFormatSchema.default("csv"),
  rows: z.string().max(2_000).nullish(),
  source: importSourceSchema.nullish(),
  accountId: z.uuid().nullish(),
  file: fileInput.optional(),
});

export const importPreviewRowSchema = z.object({
  /** 1-based data row. */
  row: z.number().int(),
  data: z.record(z.string(), z.unknown()),
  issues: z.array(z.object({ field: z.string().nullable(), message: z.string() })),
  /** What a run would do with this row. */
  action: z.enum(["create", "update", "unchanged", "error"]),
  recordId: z.uuid().nullable(),
  error: z.string().nullable(),
});
export type ImportPreviewRow = z.infer<typeof importPreviewRowSchema>;

const importers = {
  list: oc
    .route({ method: "GET", path: "/importers", tags: ["importers"], summary: "List importers" })
    .input(z.object({}))
    .output(z.array(importerSchema)),
  get: oc
    .route({
      method: "GET",
      path: "/importers/{id}",
      tags: ["importers"],
      summary: "Get an importer",
    })
    .input(z.object({ id: z.uuid() }))
    .output(importerSchema),
  create: oc
    .route({ method: "POST", path: "/importers", tags: ["importers"], summary: "Add an importer" })
    .input(importerInput)
    .output(importerSchema),
  update: oc
    .route({
      method: "PUT",
      path: "/importers/{id}",
      tags: ["importers"],
      summary: "Edit an importer",
    })
    .input(importerInput.extend({ id: z.uuid() }))
    .output(importerSchema),
  delete: oc
    .route({
      method: "DELETE",
      path: "/importers/{id}",
      tags: ["importers"],
      summary: "Delete an importer",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  /**
   * Reads a file's (or an API's) columns and suggests a mapping for a type, matching
   * headers to fields. For JSON, the columns are the rows' top-level keys.
   */
  inspect: oc
    .route({
      method: "POST",
      path: "/importers/inspect",
      tags: ["importers"],
      summary: "Read a file's columns",
    })
    .input(sourceInput.extend({ typeId: z.uuid() }))
    .output(
      z.object({
        headers: z.array(z.string()),
        rows: z.number().int(),
        sample: z.array(z.record(z.string(), z.unknown())),
        suggestedMapping: z.string(),
        /** A url or externalRef field the file seems to fill, good for matching re-runs. */
        suggestedMatchField: z.string().nullable(),
      }),
    ),
  /** What the first rows would become, without writing anything. */
  preview: oc
    .route({
      method: "POST",
      path: "/importers/preview",
      tags: ["importers"],
      summary: "Preview an import",
    })
    .input(
      importerInput.omit({ name: true, schedule: true }).extend({
        file: fileInput.optional(),
        limit: z.number().int().min(1).max(100).default(20),
      }),
    )
    .output(z.object({ rows: z.array(importPreviewRowSchema), total: z.number().int() })),
  /** Imports a file in the background; API importers fetch their source instead. */
  run: oc
    .route({
      method: "POST",
      path: "/importers/{id}/run",
      tags: ["importers"],
      summary: "Run an import",
    })
    .input(
      z.object({
        id: z.uuid(),
        file: fileInput.optional(),
        filename: z.string().max(300).nullish(),
      }),
    )
    .output(importRunSchema),
  runs: oc
    .route({
      method: "GET",
      path: "/importers/{id}/runs",
      tags: ["importers"],
      summary: "Import runs",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.array(importRunSchema)),
  getRun: oc
    .route({
      method: "GET",
      path: "/import-runs/{id}",
      tags: ["importers"],
      summary: "Get an import run",
    })
    .input(z.object({ id: z.uuid() }))
    .output(importRunSchema),
};

// ---------- Exporters ----------

export const exporterSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  typeId: z.uuid(),
  typeName: z.string().nullable(),
  format: z.enum(["csv", "json"]),
  /** JSONata over `{record, workspace}` (the shape destinations see) → one row object. */
  mapping: z.string(),
  /** JSONata condition; records where it isn't true are left out. */
  filter: z.string().nullable(),
  /** CSV column order; default: keys in order of first appearance. */
  columns: z.array(z.string()).nullable(),
  updatedAt: z.iso.datetime(),
});
export type Exporter = z.infer<typeof exporterSchema>;

const exporterInput = z.object({
  name: z.string().min(1).max(200),
  typeId: z.uuid(),
  format: z.enum(["csv", "json"]).default("csv"),
  mapping: z.string().min(1).max(20_000),
  filter: z.string().max(5_000).nullish(),
  columns: z.array(z.string().min(1).max(200)).max(200).nullish(),
});

export const exportTemplateSchema = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string(),
  format: z.enum(["csv", "json"]),
  mapping: z.string(),
  filter: z.string().nullable(),
  columns: z.array(z.string()).nullable(),
});

const exportFileSchema = z.object({
  filename: z.string(),
  contentType: z.string(),
  content: z.string(),
  count: z.number().int(),
  /** Records whose mapping failed (left out), first few. */
  errors: z.array(z.object({ recordId: z.uuid(), message: z.string() })),
});

const exporters = {
  list: oc
    .route({ method: "GET", path: "/exporters", tags: ["exporters"], summary: "List exporters" })
    .input(z.object({}))
    .output(z.array(exporterSchema)),
  get: oc
    .route({
      method: "GET",
      path: "/exporters/{id}",
      tags: ["exporters"],
      summary: "Get an exporter",
    })
    .input(z.object({ id: z.uuid() }))
    .output(exporterSchema),
  create: oc
    .route({ method: "POST", path: "/exporters", tags: ["exporters"], summary: "Add an exporter" })
    .input(exporterInput)
    .output(exporterSchema),
  update: oc
    .route({
      method: "PUT",
      path: "/exporters/{id}",
      tags: ["exporters"],
      summary: "Edit an exporter",
    })
    .input(exporterInput.extend({ id: z.uuid() }))
    .output(exporterSchema),
  delete: oc
    .route({
      method: "DELETE",
      path: "/exporters/{id}",
      tags: ["exporters"],
      summary: "Delete an exporter",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  /** Ready-made mappings for other apps' import formats (adjust field keys to your type). */
  templates: oc
    .route({
      method: "GET",
      path: "/exporters/templates",
      tags: ["exporters"],
      summary: "Exporter templates",
    })
    .input(z.object({}))
    .output(z.array(exportTemplateSchema)),
  /** Renders the first records with an unsaved config. */
  preview: oc
    .route({
      method: "POST",
      path: "/exporters/preview",
      tags: ["exporters"],
      summary: "Preview an export",
    })
    .input(
      exporterInput
        .omit({ name: true })
        .extend({ limit: z.number().int().min(1).max(50).default(10) }),
    )
    .output(exportFileSchema),
  /** Renders the whole file. */
  run: oc
    .route({
      method: "POST",
      path: "/exporters/{id}/run",
      tags: ["exporters"],
      summary: "Run an export",
    })
    .input(z.object({ id: z.uuid() }))
    .output(exportFileSchema),
};

// ---------- Workspace exports ----------

export const workspaceExportSchema = z.object({
  id: z.uuid(),
  status: z.enum(["queued", "running", "done", "failed"]),
  trigger: z.enum(["manual", "scheduled"]),
  filename: z.string().nullable(),
  bytes: z.number().int().nullable(),
  /** Records per type key, plus totals. */
  counts: z.record(z.string(), z.number().int()),
  error: z.string().nullable(),
  /** Download with the session: `GET /api/exports/{id}`. */
  downloadPath: z.string().nullable(),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
});
export type WorkspaceExport = z.infer<typeof workspaceExportSchema>;

const exportsApi = {
  list: oc
    .route({
      method: "GET",
      path: "/exports",
      tags: ["exports"],
      summary: "List workspace exports",
    })
    .input(z.object({}))
    .output(z.array(workspaceExportSchema)),
  /**
   * Exports the whole workspace as a zip: `workspace.json` (types, records, routes, rules,
   * views, destinations without credentials), one CSV per type, and one Markdown file per
   * record with YAML front matter (Obsidian-readable).
   */
  create: oc
    .route({ method: "POST", path: "/exports", tags: ["exports"], summary: "Export the workspace" })
    .input(z.object({}))
    .output(workspaceExportSchema),
  delete: oc
    .route({
      method: "DELETE",
      path: "/exports/{id}",
      tags: ["exports"],
      summary: "Delete an export",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
};

export const transferContract = { importers, exporters, exports: exportsApi };
