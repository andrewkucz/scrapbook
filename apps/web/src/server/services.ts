/**
 * Process-wide singletons. Server-only: never import from client code.
 *
 * Kept on `globalThis` so dev-server reloads and the Nitro plugin share one instance
 * (one DB pool, one pg-boss runner) instead of starting duplicates.
 */
import path from "node:path";

import { createAuth } from "@scrapbook/auth";
import {
  BridgeRegistry,
  DEFAULT_CLASSIFIER_MODEL,
  DEFAULT_SITES_MODEL,
  type InboxDeps,
  JobRuntime,
  SecretBox,
  WorkspaceScope,
  accountRefreshJob,
  autoEnrichJob,
  digestsJob,
  scheduledImportsJob,
  destinationSendJob,
  evalJob,
  importJob,
  workspaceExportJobs,
  inboxProcessJob,
  setUpAllWorkspaces,
  siteRunJob,
  siteSessionsCheckJob,
  failInterruptedSiteRuns,
  systemJobs,
  typeMigrationJob,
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
  // Site drafts use their own, stronger model (ADR 0034).
  const sitesModel = ENV.SITES_MODEL || DEFAULT_SITES_MODEL;
  const sitesLlm = ENV.OPENROUTER_API_KEY
    ? { apiKey: ENV.OPENROUTER_API_KEY, model: sitesModel }
    : null;
  const exportDeps: { exportDir: string; jobs?: JobRuntime } = {
    exportDir: ENV.EXPORT_DIR || "./data/exports",
  };
  // The inbox job queues destination sends, so it needs the runtime it runs in.
  const inboxDeps: InboxDeps = { box, llm };
  // Auto enrichment and digests queue sends, so they also get the runtime.
  // Connected bridges (ADR 0032): sign-in jobs and API calls find them here.
  const bridges = new BridgeRegistry();
  // Browser capabilities (ADR 0035) run in the bridge, wherever they're used.
  const enrichJobDeps: { box: SecretBox; jobs?: JobRuntime; bridges: BridgeRegistry } = {
    box,
    bridges,
  };
  const kernelJobs = [
    typeMigrationJob(scopeFor),
    destinationSendJob(scopeFor, { box, bridges }),
    accountRefreshJob(db, box),
    inboxProcessJob(scopeFor, inboxDeps),
    evalJob(scopeFor, { llm }),
    importJob(scopeFor),
    autoEnrichJob(scopeFor, enrichJobDeps),
    digestsJob(db, enrichJobDeps),
    scheduledImportsJob(db, enrichJobDeps),
    ...workspaceExportJobs(db, scopeFor, exportDeps),
    siteRunJob(scopeFor, { box, bridges, llm: sitesLlm }),
    siteSessionsCheckJob(db, { box }),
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
    bridges,
    appUrl: ENV.BETTER_AUTH_URL,
    llm,
    classifierModel,
    sitesLlm,
    sitesModel,
    exportDir: exportDeps.exportDir,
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

export const { db, auth, jobs, box, bridges, appUrl, exportDir } = services;

/** Kernel migrations live in packages/db; resolved from the web app's working directory. */
export const migrationsFolder =
  process.env.MIGRATIONS_DIR ?? path.resolve(process.cwd(), "../../packages/db/src/migrations");

/** Applies migrations, then starts pg-boss workers and cron. Runs once per process. */
export function boot(): Promise<void> {
  services.booted ??= (async () => {
    await migrateDb(db, migrationsFolder);
    await setUpAllWorkspaces(db);
    await failInterruptedSiteRuns(db);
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
