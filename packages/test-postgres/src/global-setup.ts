import { startTestPostgres, type TestPostgres } from "./index";

/**
 * Runs once per `vp test` (root vite.config.ts): starts a throwaway Postgres, then creates a
 * fresh, migrated `scrapbook_test` database on it. Set TEST_DATABASE_URL to use a server of
 * your own instead (the database name must end in `_test`; it's dropped and recreated).
 */
export default async function setup() {
  let server: TestPostgres | null = null;
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    server = await startTestPostgres();
    url = server.url;
    // Test workers start after this and inherit the environment.
    process.env.TEST_DATABASE_URL = url;
  }
  try {
    // Imported now: the module reads TEST_DATABASE_URL when it loads.
    const { resetTestDatabase } = await import("@scrapbook/db/testing");
    await resetTestDatabase(url);
  } catch (error) {
    await server?.stop();
    throw error;
  }
  return async () => {
    await server?.stop();
  };
}
