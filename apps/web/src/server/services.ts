/**
 * Process-wide singletons. Server-only: never import from client code.
 *
 * Kept on `globalThis` so dev-server reloads and the Nitro plugin share one instance
 * (one DB pool, one pg-boss runner) instead of starting duplicates.
 */
import path from "node:path";

import { createAuth } from "@scrapbook/auth";
import {
  JobRuntime,
  SecretBox,
  WorkspaceScope,
  accountRefreshJob,
  destinationSendJob,
  setUpAllWorkspaces,
  systemJobs,
  typeMigrationJob,
} from "@scrapbook/core";
import { createDb, migrateDb } from "@scrapbook/db";

import { ENV } from "../env";

function createServices() {
  const db = createDb(ENV);
  const auth = createAuth(ENV, db);
  const box = new SecretBox(ENV.SECRETS_MASTER_KEY);
  const scopeFor = (workspaceId: string) => new WorkspaceScope(db, workspaceId);
  const kernelJobs = [
    typeMigrationJob(scopeFor),
    destinationSendJob(scopeFor, { box }),
    accountRefreshJob(db, box),
  ];
  const jobs = new JobRuntime([...systemJobs, ...kernelJobs], {
    connectionString: ENV.DATABASE_URL,
    work: ENV.JOBS_ENABLED !== false,
  });
  return { db, auth, jobs, box, appUrl: ENV.BETTER_AUTH_URL };
}

type Services = ReturnType<typeof createServices> & { booted?: Promise<void> };

const g = globalThis as typeof globalThis & { __scrapbook?: Services };
const services: Services = (g.__scrapbook ??= createServices());

export const { db, auth, jobs, box, appUrl } = services;

/** Kernel migrations live in packages/db; resolved from the web app's working directory. */
export const migrationsFolder =
  process.env.MIGRATIONS_DIR ?? path.resolve(process.cwd(), "../../packages/db/src/migrations");

/** Applies migrations, then starts pg-boss workers and cron. Runs once per process. */
export function boot(): Promise<void> {
  services.booted ??= (async () => {
    await migrateDb(db, migrationsFolder);
    await setUpAllWorkspaces(db);
    await jobs.start();
    console.log(
      `[boot] migrations applied, jobs ${ENV.JOBS_ENABLED === false ? "send-only" : "running"}`,
    );
  })().catch((err) => {
    services.booted = undefined;
    throw err;
  });
  return services.booted;
}
