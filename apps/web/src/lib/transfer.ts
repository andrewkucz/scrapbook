/**
 * Pure helpers for importers, exporters and workspace exports (ADR 0023).
 */
import type { ImportPreviewRow, ImportRun, Importer, WorkspaceExport } from "@scrapbook/contract";
import { parseCsvRows } from "@scrapbook/core/csv";
import type { FieldDef } from "@scrapbook/fields/defs";

import type { BadgeTone } from "./integrations";

/** The API's limit for an uploaded CSV (`importers.inspect`/`preview`/`run`). */
export const MAX_IMPORT_BYTES = 5_000_000;

/** Why a picked file can't be imported, or null when it's fine. */
export function importFileProblem(file: { name: string; size: number }): string | null {
  if (file.size === 0) return `${file.name} is empty.`;
  if (file.size > MAX_IMPORT_BYTES) {
    return `${file.name} is ${formatBytes(file.size)}; the limit is ${formatBytes(MAX_IMPORT_BYTES)}.`;
  }
  return null;
}

/** "820 B", "4.2 KB", "3.1 MB". */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "—";
  if (bytes < 1000) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let n = bytes;
  let unit = "B";
  for (const u of units) {
    if (n < 1000) break;
    n /= 1000;
    unit = u;
  }
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${unit}`;
}

// ---------- Importer sources ----------

export type ImportFormat = Importer["format"];
export type ImportSchedule = Importer["schedule"];

export const IMPORT_FORMATS: { value: ImportFormat; label: string; description: string }[] = [
  { value: "csv", label: "CSV file", description: "An export with a header row." },
  {
    value: "json",
    label: "JSON file",
    description: "An array of objects, or a document with one.",
  },
  { value: "api", label: "API", description: "A URL that returns JSON, fetched on each run." },
  {
    value: "site",
    label: "Website",
    description: "A website's capability, run signed in on each run.",
  },
];

/** "CSV", "JSON", "API" or "Website". */
export function importFormatLabel(format: ImportFormat): string {
  if (format === "site") return "Website";
  return format === "api" ? "API" : format.toUpperCase();
}

/** API and website importers fetch their source on each run; files are uploaded. */
export function isRemoteFormat(format: ImportFormat): format is "api" | "site" {
  return format === "api" || format === "site";
}

/** What the file picker accepts and says for a file format. */
export function importFilePicker(format: "csv" | "json"): {
  accept: string;
  label: string;
  hint: string;
} {
  return format === "json"
    ? {
        accept: ".json,application/json,text/plain",
        label: "Drop a JSON file here, or choose one",
        hint: "JSON, up to 5 MB",
      }
    : {
        accept: ".csv,text/csv,text/plain",
        label: "Drop a CSV here, or choose a file",
        hint: "CSV, up to 5 MB",
      };
}

export const IMPORT_SCHEDULES: { value: ImportSchedule; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "hourly", label: "Hourly" },
  { value: "daily", label: "Daily" },
];

/** Why an API importer's URL can't be fetched, or null when it's fine ("" is "required"). */
export function sourceUrlProblem(url: string): string | null {
  const text = url.trim();
  if (!text) return "Enter the URL to fetch.";
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return "Not a URL.";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "Only http and https URLs.";
  }
  return null;
}

/** A provider key for an account added from an API importer: the URL's host, without `www.`. */
export function providerFromUrl(url: string): string | null {
  try {
    const host = new URL(url.trim()).hostname.toLowerCase();
    return host.replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

export type HeaderRow = { key: string; value: string };

/** Request headers from key/value rows; blank keys are skipped, undefined when none are left. */
export function headersFromRows(rows: HeaderRow[]): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const r of rows) {
    const key = r.key.trim();
    if (key) out[key] = r.value;
  }
  return Object.keys(out).length ? out : undefined;
}

export function headerRowsFrom(headers: Record<string, string> | undefined | null): HeaderRow[] {
  return Object.entries(headers ?? {}).map(([key, value]) => ({ key, value }));
}

/** An importer's full config as `importers.update` takes it, with `patch` applied. */
export function importerUpdateInput(
  importer: Importer,
  patch: Partial<Pick<Importer, "schedule">> = {},
) {
  return {
    id: importer.id,
    name: importer.name,
    typeId: importer.typeId,
    format: importer.format,
    mapping: importer.mapping,
    matchField: importer.matchField,
    rows: importer.rows,
    source: importer.source,
    accountId: importer.accountId,
    schedule: importer.schedule,
    ...patch,
  };
}

// ---------- Import runs ----------

/** Import runs and workspace exports both wait in these states; pages poll meanwhile. */
export function isTransferPending(status: string): boolean {
  return status === "queued" || status === "running";
}

export function transferStatusTone(status: string): BadgeTone {
  switch (status) {
    case "done":
      return "default";
    case "failed":
      return "destructive";
    default:
      return "secondary";
  }
}

export const PREVIEW_ACTIONS: ImportPreviewRow["action"][] = [
  "create",
  "update",
  "unchanged",
  "error",
];

export function importActionTone(action: ImportPreviewRow["action"]): BadgeTone {
  switch (action) {
    case "create":
      return "default";
    case "update":
      return "outline";
    case "unchanged":
      return "secondary";
    case "error":
      return "destructive";
  }
}

/** How many preview rows would do each thing, e.g. `{create: 3, update: 1, …}`. */
export function countActions(
  rows: Pick<ImportPreviewRow, "action">[],
): Record<ImportPreviewRow["action"], number> {
  const out = { create: 0, update: 0, unchanged: 0, error: 0 };
  for (const r of rows) out[r.action]++;
  return out;
}

/** "3 created · 1 updated · 2 unchanged" (zero counts left out; "nothing yet" when empty). */
export function importRunSummary(
  run: Pick<ImportRun, "created" | "updated" | "unchanged" | "failed" | "invalid">,
): string {
  const parts = [
    [run.created, "created"],
    [run.updated, "updated"],
    [run.unchanged, "unchanged"],
    [run.failed, "failed"],
    [run.invalid, "need fixing"],
  ] as const;
  const shown = parts.filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`);
  return shown.length ? shown.join(" · ") : "nothing yet";
}

// ---------- Fields ----------

/** Fields of the given kinds, e.g. url and externalRef fields for an importer's match field. */
export function fieldsOfKind(
  fields: FieldDef[] | undefined,
  kinds: FieldDef["kind"][],
): FieldDef[] {
  return (fields ?? []).filter((f) => kinds.includes(f.kind));
}

/** Fields a row can be matched on across runs: anything but relations. */
export function matchableFields(fields: FieldDef[] | undefined): FieldDef[] {
  return (fields ?? []).filter((f) => f.kind !== "relation");
}

// ---------- Exporters ----------

/** Column names from a textarea: one per line (or comma separated), trimmed, no duplicates. */
export function parseColumns(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/[\n,]/)) {
    const c = part.trim();
    if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

/** Moves `columns[from]` one place up (`-1`) or down (`1`). */
export function moveColumn(columns: string[], from: number, by: -1 | 1): string[] {
  const to = from + by;
  if (from < 0 || from >= columns.length || to < 0 || to >= columns.length) return columns;
  const next = [...columns];
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next;
}

/** Rendered CSV as a header row and data rows, for a preview table. */
export function csvTable(content: string): { headers: string[]; rows: string[][] } {
  const rows = parseCsvRows(content).filter((r) => !(r.length === 1 && r[0] === ""));
  const [headers = [], ...rest] = rows;
  return { headers, rows: rest };
}

/** The parsed JSON of a rendered export, or the text when it doesn't parse. */
export function parseJsonContent(content: string): unknown {
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return content;
  }
}

// ---------- Workspace exports ----------

/** "12 records" or the totals the export recorded, e.g. "12 records · 3 types". */
export function exportCountsLabel(counts: WorkspaceExport["counts"]): string {
  const total =
    counts.records ??
    Object.entries(counts)
      .filter(([k]) => !["records", "types"].includes(k))
      .reduce((sum, [, n]) => sum + n, 0);
  const parts = [`${total} record${total === 1 ? "" : "s"}`];
  if (counts.types !== undefined)
    parts.push(`${counts.types} type${counts.types === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

export const EXPORT_SCHEDULES = [
  { value: "off", label: "Off" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
] as const;

export const DEFAULT_EXPORT_KEEP = 7;

/** `exportKeep` from a typed value: a whole number from 1 to 100, else null. */
export function parseKeep(text: string): number | null {
  const n = Number(text);
  return text.trim() !== "" && Number.isInteger(n) && n >= 1 && n <= 100 ? n : null;
}
