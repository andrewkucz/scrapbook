import type { Database } from "@scrapbook/db";
import { sql } from "drizzle-orm";

import { defineJob } from "./jobs";

/** Cron heartbeat: proves the scheduler and workers are alive. Shown on /health. */
export const heartbeatJob = defineJob({
  name: "system.heartbeat",
  cron: "* * * * *",
  retryLimit: 0,
  handler: async () => ({ at: new Date().toISOString() }),
});

/** Round-trip check for the job pipeline: echoes its input. */
export const pingJob = defineJob<{ workspaceId: string; message?: string }, { pong: string }>({
  name: "system.ping",
  handler: async (job) => ({ pong: job.data.message ?? "pong" }),
});

export const systemJobs = [heartbeatJob, pingJob];

/** Last completed heartbeat, read from pg-boss's own tables (works across processes). */
export async function lastHeartbeatAt(db: Database, schema = "pgboss"): Promise<Date | null> {
  try {
    const result = await db.execute<{ at: Date | string | null }>(
      sql`select max(completed_on) as at from ${sql.identifier(schema)}.job
          where name = ${heartbeatJob.name} and state = 'completed'`,
    );
    const at = result.rows[0]?.at;
    return at ? new Date(at) : null;
  } catch {
    return null; // pg-boss not installed yet
  }
}

export async function databaseReachable(db: Database): Promise<boolean> {
  return db
    .execute(sql`select 1`)
    .then(() => true)
    .catch(() => false);
}
