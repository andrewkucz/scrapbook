import { schema } from "@scrapbook/db";
import { createTestDb } from "@scrapbook/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { WorkspaceScope } from "./scope";
import { createTestUser } from "./test-helpers";
import { createWorkspace, ensureDefaultWorkspace, resolveWorkspace } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

describe("WorkspaceScope isolation", () => {
  let a: WorkspaceScope;
  let b: WorkspaceScope;
  let recordInA: string;

  beforeAll(async () => {
    const user = await createTestUser(db);
    const wsA = await createWorkspace(db, user.id, { key: "a", name: "A" });
    const wsB = await createWorkspace(db, user.id, { key: "b", name: "B" });
    a = new WorkspaceScope(db, wsA.id);
    b = new WorkspaceScope(db, wsB.id);
    recordInA = (await a.insert(schema.records, { title: "only in A", data: { k: 1 } })).id;
    await b.insert(schema.records, { title: "only in B" });
  });

  it("pins workspace_id on insert, even if the caller passes another one", async () => {
    const row = await a.insert(schema.records, {
      title: "sneaky",
      ...({ workspaceId: b.workspaceId } as object),
    });
    expect(row.workspaceId).toBe(a.workspaceId);
  });

  it("only lists rows from its own workspace", async () => {
    const titlesA = (await a.findMany(schema.records)).map((r) => r.title);
    const titlesB = (await b.findMany(schema.records)).map((r) => r.title);
    expect(titlesA).toContain("only in A");
    expect(titlesA).not.toContain("only in B");
    expect(titlesB).toEqual(["only in B"]);
  });

  it("keeps the workspace filter when the caller adds conditions", async () => {
    const rows = await b.findMany(schema.records, { where: eq(schema.records.id, recordInA) });
    expect(rows).toEqual([]);
  });

  it("cannot read, update or delete another workspace's row by id", async () => {
    expect(await b.findById(schema.records, recordInA)).toBeNull();
    expect(await b.update(schema.records, recordInA, { title: "hijacked" })).toBeNull();
    expect(await b.delete(schema.records, recordInA)).toBe(false);
    expect((await a.findById(schema.records, recordInA))?.title).toBe("only in A");
  });

  it("cannot move a row to another workspace via update", async () => {
    const moved = await a.update(schema.records, recordInA, {
      ...({ workspaceId: b.workspaceId } as object),
      title: "still in A",
    });
    expect(moved?.workspaceId).toBe(a.workspaceId);
  });
});

describe("workspace resolution", () => {
  it("creates a default workspace on first use", async () => {
    const user = await createTestUser(db);
    const all = await ensureDefaultWorkspace(db, user.id);
    expect(all.map((w) => w.name)).toEqual(["Personal"]);
    expect(all[0]!.key).toMatch(/^personal(_\d+)?$/);
    expect(await ensureDefaultWorkspace(db, user.id)).toHaveLength(1);
  });

  it("refuses a workspace owned by someone else", async () => {
    const alice = await createTestUser(db);
    const bob = await createTestUser(db);
    const [bobs] = await ensureDefaultWorkspace(db, bob.id);
    expect(await resolveWorkspace(db, alice.id, bobs!.id)).toBeNull();
    expect((await resolveWorkspace(db, bob.id, bobs!.id))?.workspace.id).toBe(bobs!.id);
  });
});
