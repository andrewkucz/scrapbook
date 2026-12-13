/**
 * The one API surface (ADR 0013). Defined contract-first: the web app implements it, and the
 * web client, the Expo app and the OpenAPI spec (`/api/v1`) all derive from it.
 *
 * Workspace context: send `x-workspace-id` to act in a specific workspace; without it a
 * request acts in the caller's first workspace.
 */
import { oc } from "@orpc/contract";
import type { ContractRouterClient } from "@orpc/contract";
import { z } from "zod";

export const WORKSPACE_HEADER = "x-workspace-id";

export const workspaceSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  name: z.string(),
  icon: z.string().nullable(),
  settings: z.object({
    aiEnabled: z.boolean().optional(),
    hiddenFromSearch: z.boolean().optional(),
  }),
});
export type Workspace = z.infer<typeof workspaceSchema>;

export const userSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
});

export const jobStateSchema = z.enum([
  "created",
  "retry",
  "active",
  "completed",
  "cancelled",
  "failed",
]);

export const jobSchema = z.object({
  id: z.string(),
  name: z.string(),
  state: jobStateSchema,
  retryCount: z.number().int(),
  output: z.unknown().nullable(),
  createdOn: z.iso.datetime(),
  completedOn: z.iso.datetime().nullable(),
});

const system = {
  health: oc
    .route({
      method: "GET",
      path: "/health",
      tags: ["system"],
      summary: "Liveness: database and job runner status",
    })
    .output(
      z.object({
        ok: z.boolean(),
        db: z.boolean(),
        jobs: z.object({
          running: z.boolean(),
          lastHeartbeatAt: z.iso.datetime().nullable(),
        }),
      }),
    ),
  ping: oc
    .route({
      method: "POST",
      path: "/system/ping",
      tags: ["system"],
      summary: "Queue a ping job in the current workspace",
    })
    .input(z.object({ message: z.string().max(200).optional() }))
    .output(z.object({ jobId: z.string() })),
  job: oc
    .route({
      method: "GET",
      path: "/system/jobs/{id}",
      tags: ["system"],
      summary: "Get a system job queued from the current workspace",
    })
    .input(z.object({ id: z.string() }))
    .output(jobSchema),
};

const me = {
  get: oc
    .route({
      method: "GET",
      path: "/me",
      tags: ["me"],
      summary: "The signed-in user, their workspaces and the current workspace",
    })
    .output(
      z.object({
        user: userSchema,
        workspaces: z.array(workspaceSchema),
        currentWorkspaceId: z.uuid(),
      }),
    ),
};

const workspaces = {
  list: oc
    .route({ method: "GET", path: "/workspaces", tags: ["workspaces"], summary: "List workspaces" })
    .output(z.array(workspaceSchema)),
};

export const contract = { system, me, workspaces };

export type Contract = typeof contract;
export type ApiClient = ContractRouterClient<Contract>;
