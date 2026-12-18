/**
 * A throwaway Postgres 18 server for tests, from the binaries `embedded-postgres` installs
 * with npm: no Docker, and nothing to start first. It's its own package so the binaries stay
 * out of the web app's install (and its Docker image).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import EmbeddedPostgres from "embedded-postgres";

export type TestPostgres = {
  /** Connection URL for `database` on the server. */
  url: string;
  /** Stops the server and deletes its data. */
  stop: () => Promise<void>;
};

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === "object") resolve(address.port);
        else reject(new Error("Couldn't find a free port for the test Postgres"));
      });
    });
  });
}

/** Starts a fresh server in a temporary directory, listening on a free port. */
export async function startTestPostgres(database = "scrapbook_test"): Promise<TestPostgres> {
  const [databaseDir, port] = await Promise.all([
    mkdtemp(path.join(tmpdir(), "scrapbook-test-pg-")),
    freePort(),
  ]);
  const log: string[] = [];
  const server = new EmbeddedPostgres({
    databaseDir,
    port,
    user: "postgres",
    password: "password",
    persistent: false,
    initdbFlags: ["--encoding=UTF8", "--no-sync"],
    // Durability doesn't matter for a database that's deleted afterwards.
    postgresFlags: [
      "-c",
      "fsync=off",
      "-c",
      "synchronous_commit=off",
      "-c",
      "full_page_writes=off",
    ],
    onLog: (message) => log.push(message),
    onError: (error) => log.push(String(error)),
  });
  try {
    await server.initialise();
    await server.start();
  } catch (error) {
    await server.stop().catch(() => undefined);
    await rm(databaseDir, { recursive: true, force: true });
    throw new Error(`The test Postgres didn't start:\n${log.join("").trim()}`, { cause: error });
  }
  return {
    url: `postgresql://postgres:password@127.0.0.1:${port}/${database}`,
    stop: () => server.stop(),
  };
}
