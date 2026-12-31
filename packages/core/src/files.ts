/**
 * Uploaded files (ADR 0040): a `files` row per upload, bytes on disk under
 * `FILES_DIR/<workspace id>/<file id>`. Records hold a reference in a `file` field; a daily
 * job deletes uploads that nothing references.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { MAX_UPLOAD_BYTES } from "@scrapbook/contract";
import { type Database, schema } from "@scrapbook/db";
import type { FileValue } from "@scrapbook/fields";
import { and, eq, inArray, lt, sql } from "drizzle-orm";

import { ValidationError } from "./errors";
import { defineJob } from "./jobs";
import { WorkspaceScope } from "./scope";

export const FILES_CLEANUP_JOB = "files.cleanup";
/** An upload is unreferenced until its record is saved, so new ones are left alone. */
const GRACE_MS = 24 * 3_600_000;

type FileRow = typeof schema.files.$inferSelect;

export const toFileValue = (r: FileRow): FileValue => ({
  id: r.id,
  name: r.name,
  contentType: r.contentType,
  size: r.size,
});

export function workspaceFilesDir(filesDir: string, workspaceId: string): string {
  return path.join(path.resolve(filesDir), workspaceId);
}

const filePath = (filesDir: string, r: { workspaceId: string; id: string }) =>
  path.join(workspaceFilesDir(filesDir, r.workspaceId), r.id);

/** A display name: no path, no control characters. It's never used as a path on disk. */
function cleanName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? "";
  const printable = Array.from(base)
    .filter((c) => c >= " " && c !== "\u007f")
    .join("");
  return printable.trim().slice(-200) || "file";
}

const CONTENT_TYPE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/;

export async function saveFile(
  scope: WorkspaceScope,
  filesDir: string,
  input: { name: string; contentType?: string; bytes: Uint8Array; id?: string },
): Promise<FileValue> {
  if (input.bytes.byteLength === 0) throw new ValidationError("The file is empty");
  if (input.bytes.byteLength > MAX_UPLOAD_BYTES) {
    throw new ValidationError(`Files can be up to ${MAX_UPLOAD_BYTES / 1_000_000} MB`);
  }
  const type = input.contentType?.split(";")[0]!.trim().toLowerCase() ?? "";
  const id = input.id ?? randomUUID();
  const target = filePath(filesDir, { workspaceId: scope.workspaceId, id });
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, input.bytes, { flag: "wx" });
  try {
    const row = await scope.insert(schema.files, {
      id,
      name: cleanName(input.name),
      contentType: CONTENT_TYPE.test(type) ? type : "application/octet-stream",
      size: input.bytes.byteLength,
    });
    return toFileValue(row);
  } catch (e) {
    await rm(target, { force: true });
    throw e;
  }
}

/** Files by id, in this workspace only. */
export async function filesById(
  scope: WorkspaceScope,
  ids: string[],
): Promise<Map<string, FileValue>> {
  if (!ids.length) return new Map();
  const rows = await scope.findMany(schema.files, { where: inArray(schema.files.id, ids) });
  return new Map(rows.map((r) => [r.id, toFileValue(r)]));
}

/** A file's bytes, or null if they're missing from disk. */
export async function readFileBytes(
  scope: WorkspaceScope,
  filesDir: string,
  id: string,
): Promise<Uint8Array | null> {
  return readFile(filePath(filesDir, { workspaceId: scope.workspaceId, id })).catch((e) => {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  });
}

/** A file in one of the owner's workspaces, for downloads (the URL carries no workspace). */
export async function fileForOwner(
  db: Database,
  ownerId: string,
  id: string,
  filesDir: string,
): Promise<(FileValue & { path: string }) | null> {
  const [found] = await db
    .select({ file: schema.files })
    .from(schema.files)
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.files.workspaceId))
    .where(and(eq(schema.files.id, id), eq(schema.workspaces.ownerId, ownerId)));
  return found ? { ...toFileValue(found.file), path: filePath(filesDir, found.file) } : null;
}

/** Types a browser may show in place. Anything else (HTML, SVG…) could run script: download. */
const INLINE =
  /^(image\/(png|jpeg|gif|webp|avif)|application\/pdf|text\/plain|(audio|video)\/[\w.+-]+)$/;

/** Response headers for serving an upload from the app's own origin. */
export function fileHeaders(file: FileValue): Record<string, string> {
  const inline = INLINE.test(file.contentType);
  return {
    "content-type": inline ? file.contentType : "application/octet-stream",
    "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(
      file.name,
    ).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
    "x-content-type-options": "nosniff",
    // A file never changes under its id.
    "cache-control": "private, max-age=31536000, immutable",
  };
}

/**
 * Deletes uploads older than a day that no record mentions. Deleted records still count (they
 * stay in the database), and so do agent proposals waiting in the inbox.
 */
export async function cleanUpFiles(
  db: Database,
  filesDir: string,
  now = new Date(),
): Promise<number> {
  const f = schema.files;
  const old = await db
    .select({ id: f.id, workspaceId: f.workspaceId })
    .from(f)
    .where(lt(f.createdAt, new Date(now.getTime() - GRACE_MS)));
  const byWorkspace = new Map<string, typeof old>();
  for (const r of old) {
    byWorkspace.set(r.workspaceId, [...(byWorkspace.get(r.workspaceId) ?? []), r]);
  }
  let deleted = 0;
  for (const [workspaceId, rows] of byWorkspace) {
    // Every id-shaped string in the workspace's data, in one pass over it.
    const used = await db.execute<{ id: string }>(sql`
      select distinct m[1] as id from (
        select data::text as t from ${schema.records} where workspace_id = ${workspaceId}
        union all
        select proposal::text from ${schema.inboxItems}
        where workspace_id = ${workspaceId} and proposal is not null
      ) s, regexp_matches(s.t, '"id": "([0-9a-f-]{36})"', 'g') m`);
    const keep = new Set(used.rows.map((r) => r.id));
    const scope = new WorkspaceScope(db, workspaceId);
    for (const row of rows) {
      if (keep.has(row.id)) continue;
      await scope.delete(f, row.id);
      await rm(filePath(filesDir, row), { force: true });
      deleted++;
    }
  }
  return deleted;
}

export function filesCleanupJob(db: Database, filesDir: string) {
  return defineJob<Record<string, never>, { deleted: number }>({
    name: FILES_CLEANUP_JOB,
    cron: "41 4 * * *",
    retryLimit: 0,
    handler: async () => ({ deleted: await cleanUpFiles(db, filesDir) }),
  });
}
