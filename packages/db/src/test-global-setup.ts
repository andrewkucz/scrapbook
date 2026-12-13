import { resetTestDatabase } from "./testing";

/** Fresh, migrated `*_test` database for every `vp test` run (root vite.config.ts). */
export default async function setup() {
  await resetTestDatabase();
}
