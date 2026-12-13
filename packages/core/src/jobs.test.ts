import { TEST_DATABASE_URL } from "@scrapbook/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { JobRuntime } from "./jobs";
import { heartbeatJob, pingJob, systemJobs } from "./system-jobs";

async function waitFor<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("timed out");
}

describe("JobRuntime (pg-boss)", () => {
  const runtime = new JobRuntime(systemJobs, { connectionString: TEST_DATABASE_URL });
  const ws = "00000000-0000-7000-8000-000000000001";

  beforeAll(() => runtime.start());
  afterAll(() => runtime.stop());

  it("runs a queued job and stores its output", async () => {
    const id = await runtime.send(pingJob.name, { workspaceId: ws, message: "hello" });
    const job = await waitFor(async () => {
      const j = await runtime.getJob(pingJob.name, id, ws);
      return j?.state === "completed" ? j : null;
    });
    expect(job.output).toEqual({ pong: "hello" });
  });

  it("hides a job from other workspaces", async () => {
    const id = await runtime.send(pingJob.name, { workspaceId: ws });
    expect(
      await runtime.getJob(pingJob.name, id, "00000000-0000-7000-8000-000000000002"),
    ).toBeNull();
  });

  it("registers the cron schedule", async () => {
    const schedules = await runtime.boss.getSchedules(heartbeatJob.name);
    expect(schedules.map((s) => s.cron)).toContain(heartbeatJob.cron);
  });

  it("rejects unknown job names", async () => {
    await expect(runtime.send("nope", {})).rejects.toThrow(/Unknown job/);
  });
});
