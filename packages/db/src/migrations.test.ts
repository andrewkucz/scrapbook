import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vite-plus/test";

import { migrateDb } from "./index";
import { MIGRATIONS_FOLDER, createTestDb } from "./testing";

const KERNEL_TABLES = [
  "workspaces",
  "type_defs",
  "records",
  "links",
  "external_refs",
  "inbox_items",
  "routes",
  "rules",
  "destinations",
  "accounts",
  "views",
  "decision_log",
  "weaver_sessions",
];

describe("kernel migrations", () => {
  const db = createTestDb();
  afterAll(() => db.$client.end());

  it("create every kernel table on an empty database", async () => {
    const { rows } = await db.execute<{ table_name: string }>(
      sql`select table_name from information_schema.tables where table_schema = 'public'`,
    );
    const names = rows.map((r) => r.table_name);
    expect(names).toEqual(expect.arrayContaining(KERNEL_TABLES));
    expect(names).toEqual(expect.arrayContaining(["auth_user", "auth_session", "auth_apikey"]));
    // Websites, sessions and the bridge live in Scrape Weaver (ADR 0038).
    expect(names.filter((n) => n.startsWith("site_") || n === "bridge_tokens")).toEqual([]);
  });

  it("give every kernel table except workspaces a non-null workspace_id", async () => {
    const { rows } = await db.execute<{ table_name: string; is_nullable: string }>(
      sql`select table_name, is_nullable from information_schema.columns
          where table_schema = 'public' and column_name = 'workspace_id'`,
    );
    const scoped = new Map(rows.map((r) => [r.table_name, r.is_nullable]));
    for (const table of KERNEL_TABLES.filter((t) => t !== "workspaces")) {
      expect(scoped.get(table), table).toBe("NO");
    }
  });

  it("are idempotent", async () => {
    await expect(migrateDb(db, MIGRATIONS_FOLDER)).resolves.toBeUndefined();
  });
});
