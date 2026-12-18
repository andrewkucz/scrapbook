/**
 * pg-boss runtime (ADR 0006). Runs inside the web process; every job carries the workspace
 * it acts for, so workers build a `WorkspaceScope` instead of touching tables directly.
 */
import { type Job, PgBoss, type SendOptions } from "pg-boss";

export type JobData = { workspaceId?: string; [key: string]: unknown };

export type JobDefinition<D extends JobData = JobData, R = unknown> = {
  name: string;
  handler: (job: Job<D>) => Promise<R>;
  /** Cron expression; the job is scheduled on start when set. */
  cron?: string;
  retryLimit?: number;
  retryDelay?: number;
  retryBackoff?: boolean;
  /** How long one run may take before pg-boss gives up on it (default 15 minutes). */
  expireInSeconds?: number;
};

export function defineJob<D extends JobData, R>(def: JobDefinition<D, R>): JobDefinition<D, R> {
  return def;
}

export type JobRuntimeOptions = {
  connectionString: string;
  /** Set false to only send jobs (no workers, no cron). */
  work?: boolean;
  schema?: string;
};

export class JobRuntime {
  readonly boss: PgBoss;
  private readonly defs = new Map<string, JobDefinition<any, any>>();
  private started = false;

  constructor(
    definitions: JobDefinition<any, any>[],
    private readonly opts: JobRuntimeOptions,
  ) {
    for (const d of definitions) this.defs.set(d.name, d);
    this.boss = new PgBoss({
      connectionString: opts.connectionString,
      schema: opts.schema ?? "pgboss",
      application_name: "scrapbook",
      schedule: opts.work !== false,
    });
    this.boss.on("error", (err) => console.error("[jobs]", err));
  }

  get isStarted() {
    return this.started;
  }

  async start() {
    if (this.started) return this;
    await this.boss.start();
    for (const def of this.defs.values()) {
      await this.boss.createQueue(def.name, {
        retryLimit: def.retryLimit ?? 3,
        retryDelay: def.retryDelay ?? 30,
        retryBackoff: def.retryBackoff ?? true,
        ...(def.expireInSeconds ? { expireInSeconds: def.expireInSeconds } : {}),
      });
      if (this.opts.work === false) continue;
      await this.boss.work<JobData>(def.name, async (jobs) => {
        const results = [];
        for (const job of jobs) results.push(await def.handler(job));
        return results.length === 1 ? results[0] : results;
      });
      if (def.cron) await this.boss.schedule(def.name, def.cron);
      else await this.boss.unschedule(def.name).catch(() => {});
    }
    this.started = true;
    return this;
  }

  async stop() {
    if (!this.started) return;
    this.started = false;
    await this.boss.stop({ graceful: true, timeout: 10_000 });
  }

  async send<D extends JobData>(name: string, data: D, options?: SendOptions): Promise<string> {
    if (!this.defs.has(name)) throw new Error(`Unknown job: ${name}`);
    const id = await this.boss.send(name, data, options ?? {});
    if (!id) throw new Error(`Job ${name} was not queued`);
    return id;
  }

  /** Fetches a job, but only if it belongs to the given workspace. */
  async getJob(name: string, id: string, workspaceId: string) {
    if (!this.defs.has(name)) return null;
    const job = await this.boss.getJobById<JobData>(name, id);
    if (!job || job.data?.workspaceId !== workspaceId) return null;
    return job;
  }
}
