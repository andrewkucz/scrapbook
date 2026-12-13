import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

import type { DatabaseConfig } from "./config";
import { relations } from "./relations";

export function createDb(env: DatabaseConfig) {
  const pool = new Pool({ connectionString: env.DATABASE_URL, max: 10 });
  return drizzle({ client: pool, relations });
}

export type Database = ReturnType<typeof createDb>;

/** Applies pending kernel migrations. Idempotent; safe to run on every boot. */
export async function migrateDb(db: Database, migrationsFolder: string) {
  await migrate(db, { migrationsFolder });
}

export * as schema from "./schema";
export type { DatabaseConfig } from "./config";
