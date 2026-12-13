/** Helpers for integration tests that run against a real Postgres test database. */
import path from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";

import { createDb, migrateDb } from "./index";

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgresql://postgres:password@localhost:5436/scrapbook_test";

export const MIGRATIONS_FOLDER = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "migrations",
);

/** Drops and recreates the test database, then applies all kernel migrations. */
export async function resetTestDatabase(url = TEST_DATABASE_URL) {
  const target = new URL(url);
  const name = target.pathname.slice(1);
  if (!/^[a-z0-9_]+_test$/.test(name)) {
    throw new Error(`Refusing to reset "${name}": test database names must end in _test`);
  }
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    await client.query(`drop database if exists "${name}" with (force)`);
    await client.query(`create database "${name}"`);
  } finally {
    await client.end();
  }
  const db = createDb({ DATABASE_URL: url });
  try {
    await migrateDb(db, MIGRATIONS_FOLDER);
  } finally {
    await db.$client.end();
  }
}

export function createTestDb() {
  return createDb({ DATABASE_URL: TEST_DATABASE_URL });
}
