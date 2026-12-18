/**
 * Helpers for integration tests that run against a real Postgres test database. The test
 * global setup (packages/test-postgres) starts a throwaway server and sets TEST_DATABASE_URL
 * before any test file loads.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";

import { createDb, migrateDb } from "./index";

function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      "TEST_DATABASE_URL isn't set. Run tests with `vp test`: its global setup starts a test Postgres.",
    );
  }
  return url;
}

export const TEST_DATABASE_URL = testDatabaseUrl();

export const MIGRATIONS_FOLDER = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "migrations",
);

/** Drops and recreates the test database, then applies all kernel migrations. */
export async function resetTestDatabase(url: string) {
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
