/**
 * Process-wide singletons. Server-only: never import from client code.
 *
 * Kept on `globalThis` so dev-server reloads and the Nitro plugin share one instance
 * (one DB pool, one pg-boss runner) instead of starting duplicates.
 */
import path from "node:path";

import { createAuth } from "@scrapbook/auth";
import {
  DEFAULT_CLASSIFIER_MODEL,
  type InboxDeps,
  JobRuntime,
  SecretBox,
  type WeaverServer,
  WorkspaceScope,
  autoEnrichJob,
  createWeaverServer,
  digestsJob,
  scheduledImportsJob,
  destinationSendJob,
  evalJob,
  filesCleanupJob,
  importJob,
  workspaceExportJobs,
  inboxProcessJob,
  setUpAllWorkspaces,
  systemJobs,
  typeMigrationJob,
  weaverSweepJob,
} from "@scrapbook/core";
import { createDb, migrateDb } from "@scrapbook/db";

import { ENV } from "../env";
import { DEFAULT_FEEDBACK_REPO } from "./feedback";

function createServices() {
  const db = createDb(ENV);
  const auth = createAuth(ENV, db);
  const box = new SecretBox(ENV.SECRETS_MASTER_KEY);
  const scopeFor = (workspaceId: string) => new WorkspaceScope(db, workspaceId);
  const classifierModel = ENV.CLASSIFIER_MODEL || DEFAULT_CLASSIFIER_MODEL;
  const llm = ENV.OPENROUTER_API_KEY
    ? { apiKey: ENV.OPENROUTER_API_KEY, model: classifierModel }
    : null;
  // Websites, their logins and OAuth accounts live in Scrape Weaver (ADR 0038, 0039); null
  // when SCRAPE_WEAVER_URL isn't set. Each workspace pairs with it and keeps its own grant.
  const weaver: WeaverServer | null = createWeaverServer({ url: ENV.SCRAPE_WEAVER_URL, box });
  const filesDir = ENV.FILES_DIR || "./data/files";
  const exportDeps: { exportDir: string; filesDir: string; jobs?: JobRuntime } = {
    exportDir: ENV.EXPORT_DIR || "./data/exports",
    filesDir,
  };
  // The inbox job queues destination sends, so it needs the runtime it runs in.
  const inboxDeps: InboxDeps = { box, llm };
  // Auto enrichment and digests queue sends, so they also get the runtime. Website
  // capabilities and Weaver accounts are used through Weaver, wherever they're used.
  const enrichJobDeps: { box: SecretBox; jobs?: JobRuntime; weaver: WeaverServer | null } = {
    box,
    weaver,
  };
  const kernelJobs = [
    typeMigrationJob(scopeFor),
    destinationSendJob(scopeFor, { box, weaver }),
    inboxProcessJob(scopeFor, inboxDeps),
    evalJob(scopeFor, { llm }),
    importJob(scopeFor),
    autoEnrichJob(scopeFor, enrichJobDeps),
    digestsJob(db, enrichJobDeps),
    scheduledImportsJob(db, enrichJobDeps),
    // Links or gives back connect sessions that completed in Weaver while nobody watched.
    weaverSweepJob(db, { box, weaver }),
    filesCleanupJob(db, filesDir),
    ...workspaceExportJobs(db, scopeFor, exportDeps),
  ];
  const jobs = new JobRuntime([...systemJobs, ...kernelJobs], {
    connectionString: ENV.DATABASE_URL,
    work: ENV.JOBS_ENABLED !== false,
  });
  inboxDeps.jobs = jobs;
  enrichJobDeps.jobs = jobs;
  exportDeps.jobs = jobs;
  return {
    db,
    auth,
    jobs,
    box,
    weaver,
    appUrl: ENV.BETTER_AUTH_URL,
    llm,
    classifierModel,
    exportDir: exportDeps.exportDir,
    filesDir,
    feedback: ENV.GITHUB_FEEDBACK_TOKEN
      ? {
          token: ENV.GITHUB_FEEDBACK_TOKEN,
          repo: ENV.GITHUB_FEEDBACK_REPO || DEFAULT_FEEDBACK_REPO,
        }
      : null,
  };
}

type Services = ReturnType<typeof createServices> & { booted?: Promise<void> };

const g = globalThis as typeof globalThis & { __scrapbook?: Services };
/**
 * Pass this whole object to `createApi` / `createContext`, never `import * as services`: the
 * module's named exports below don't include the LLM or feedback settings.
 */
export const services: Services = (g.__scrapbook ??= createServices());

export const { db, auth, jobs, box, weaver, appUrl, exportDir } = services;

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
