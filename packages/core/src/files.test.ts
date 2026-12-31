/** Uploads (ADR 0040): references resolved on save, isolation, cleanup, backup and restore. */
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createTestDb } from "@scrapbook/db/testing";
import { asFileValue } from "@scrapbook/fields";
import { strToU8 } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { cleanUpFiles, fileForOwner, fileHeaders, readFileBytes, saveFile } from "./files";
import { createRecord, deleteRecord, listRecords, updateRecord } from "./records";
import { WorkspaceScope } from "./scope";
import { createTestUser } from "./test-helpers";
import { createType } from "./types";
import { buildWorkspaceZip } from "./workspace-export";
import { restoreWorkspace } from "./workspace-restore";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
let filesDir: string;
afterAll(async () => {
  await db.$client.end();
  if (filesDir) await rm(filesDir, { recursive: true, force: true });
});

describe("files", () => {
  let userId: string;
  let scope: WorkspaceScope;
  let other: WorkspaceScope;
  let typeId: string;
  const upload = (name: string, s = scope) =>
    saveFile(s, filesDir, { name, contentType: "application/pdf", bytes: strToU8(name) });
  const onDisk = (s: WorkspaceScope, id: string) =>
    access(path.join(filesDir, s.workspaceId, id)).then(
      () => true,
      () => false,
    );

  beforeAll(async () => {
    filesDir = await mkdtemp(path.join(tmpdir(), "sb-files-"));
    userId = (await createTestUser(db)).id;
    const ws = await createWorkspace(db, userId, { key: "files_a", name: "Files" });
    const ws2 = await createWorkspace(db, userId, { key: "files_b", name: "Other" });
    scope = new WorkspaceScope(db, ws.id);
    other = new WorkspaceScope(db, ws2.id);
    typeId = (
      await createType(scope, ws, {
        name: "Docs",
        fields: [
          { key: "name", name: "Name", kind: "text", options: {} },
          { key: "doc", name: "Doc", kind: "file", options: {} },
        ],
      })
    ).id;
  });

  it("fills a reference in from the upload, whatever the caller claims", async () => {
    const file = await upload("../../etc/a.pdf");
    expect(file).toMatchObject({ name: "a.pdf", contentType: "application/pdf", size: 15 });
    const byId = await createRecord(scope, { typeId, data: { name: "id", doc: file.id } });
    expect(byId).toMatchObject({ valid: true, data: { doc: file } });
    const lied = await createRecord(scope, {
      typeId,
      data: { name: "lie", doc: { ...file, name: "x.html", contentType: "text/html" } },
    });
    expect(lied.data.doc).toEqual(file);
  });

  it("flags files from another workspace, and serves only the owner", async () => {
    const theirs = await upload("theirs.pdf", other);
    const r = await createRecord(scope, { typeId, data: { name: "x", doc: theirs.id } });
    expect(r.valid).toBe(false);
    expect(r.issues[0]?.message).toContain("no longer exists");
    expect(await fileForOwner(db, userId, theirs.id, filesDir)).toMatchObject({ id: theirs.id });
    expect(await fileForOwner(db, "someone-else", theirs.id, filesDir)).toBeNull();
    await deleteRecord(scope, r.id);
  });

  it("refuses empty files and only shows safe types in place", async () => {
    await expect(saveFile(scope, filesDir, { name: "e", bytes: strToU8("") })).rejects.toThrow(
      "empty",
    );
    const as = (contentType: string) =>
      fileHeaders({ id: "x", name: "é'.x", contentType, size: 1 });
    expect(as("image/png")["content-disposition"]).toBe("inline; filename*=UTF-8''%C3%A9%27.x");
    for (const type of ["text/html", "image/svg+xml", "application/xhtml+xml"]) {
      expect(as(type)["content-type"]).toBe("application/octet-stream");
      expect(as(type)["content-disposition"]).toMatch(/^attachment/);
    }
  });

  it("cleans up only old uploads that nothing references", async () => {
    const [kept, orphan, ofDeleted] = [await upload("k"), await upload("o"), await upload("d")];
    await createRecord(scope, { typeId, data: { name: "keeps", doc: kept.id } });
    const gone = await createRecord(scope, { typeId, data: { name: "gone", doc: ofDeleted.id } });
    await deleteRecord(scope, gone.id);
    const replaced = await createRecord(scope, { typeId, data: { doc: orphan.id } });
    await updateRecord(scope, replaced.id, { doc: kept.id });

    await cleanUpFiles(db, filesDir);
    expect(await onDisk(scope, orphan.id)).toBe(true); // too new

    await cleanUpFiles(db, filesDir, new Date(Date.now() + 2 * 86_400_000));
    expect(await onDisk(scope, orphan.id)).toBe(false);
    expect(await onDisk(scope, kept.id)).toBe(true);
    expect(await onDisk(scope, ofDeleted.id)).toBe(true);
  });

  it("travels in backups, and a restore gets its own copies", async () => {
    const { zip, counts } = await buildWorkspaceZip(scope, filesDir);
    expect(counts.files).toBeGreaterThan(0);
    const result = await restoreWorkspace(db, userId, zip, { filesDir });
    expect(result.warnings).toEqual([]);
    const restored = new WorkspaceScope(db, result.workspace.id);
    const pick = async (s: WorkspaceScope) =>
      asFileValue(
        (await listRecords(s, { search: "keeps" })).items.find((r) => r.title === "keeps")?.data
          .doc,
      )!;
    const [before, after] = [await pick(scope), await pick(restored)];
    expect(after).toEqual({ ...before, id: after.id });
    expect(after.id).not.toBe(before.id);
    expect(await readFileBytes(restored, filesDir, after.id)).toEqual(
      await readFileBytes(scope, filesDir, before.id),
    );
    expect((await listRecords(restored, { needsFixing: true })).total).toBe(0);
  });
});
