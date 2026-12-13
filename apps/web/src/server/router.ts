import { implement, ORPCError } from "@orpc/server";
import { WORKSPACE_COOKIE, WORKSPACE_HEADER, contract } from "@scrapbook/contract";
import {
  databaseReachable,
  lastHeartbeatAt,
  listWorkspaces,
  pingJob,
  resolveWorkspace,
} from "@scrapbook/core";
import type { Workspace } from "@scrapbook/core";

import type { RequestContext } from "./context";

const os = implement(contract).$context<RequestContext>();

/** Requires a session (cookie, bearer or `x-api-key`). */
const authed = os.use(async ({ context, next }) => {
  const user = context.session?.user;
  if (!user) throw new ORPCError("UNAUTHORIZED");
  return next({ context: { user } });
});

/** Resolves the workspace the call acts in. Every kernel query goes through `context.scope`. */
const scoped = authed.use(async ({ context, next }) => {
  const requested =
    context.headers.get(WORKSPACE_HEADER) ?? readCookie(context.headers, WORKSPACE_COOKIE);
  const resolved = await resolveWorkspace(context.db, context.user.id, requested);
  if (!resolved) throw new ORPCError("NOT_FOUND", { message: "Unknown workspace" });
  return next({ context: { workspace: resolved.workspace, scope: resolved.scope } });
});

function readCookie(headers: Headers, name: string): string | null {
  for (const part of (headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

const toWorkspace = (w: Workspace) => ({
  id: w.id,
  key: w.key,
  name: w.name,
  icon: w.icon,
  settings: w.settings,
});

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

export const router = os.router({
  system: {
    health: os.system.health.handler(async ({ context: { db, jobs } }) => {
      const dbOk = await databaseReachable(db);
      const heartbeat = dbOk ? await lastHeartbeatAt(db) : null;
      return {
        ok: dbOk && jobs.isStarted,
        db: dbOk,
        jobs: { running: jobs.isStarted, lastHeartbeatAt: iso(heartbeat) },
      };
    }),
    ping: scoped.system.ping.handler(async ({ input, context }) => {
      const jobId = await context.jobs.send(pingJob.name, {
        workspaceId: context.workspace.id,
        message: input.message,
      });
      return { jobId };
    }),
    job: scoped.system.job.handler(async ({ input, context }) => {
      const job = await context.jobs.getJob(pingJob.name, input.id, context.workspace.id);
      if (!job) throw new ORPCError("NOT_FOUND");
      return {
        id: job.id,
        name: job.name,
        state: job.state,
        retryCount: job.retryCount,
        output: job.output ?? null,
        createdOn: iso(job.createdOn)!,
        completedOn: iso(job.completedOn),
      };
    }),
  },
  me: {
    get: scoped.me.get.handler(async ({ context }) => {
      const all = await listWorkspaces(context.db, context.user.id);
      return {
        user: { id: context.user.id, name: context.user.name, email: context.user.email },
        workspaces: all.map(toWorkspace),
        currentWorkspaceId: context.workspace.id,
      };
    }),
  },
  workspaces: {
    list: scoped.workspaces.list.handler(async ({ context }) =>
      (await listWorkspaces(context.db, context.user.id)).map(toWorkspace),
    ),
  },
});

export type Router = typeof router;
