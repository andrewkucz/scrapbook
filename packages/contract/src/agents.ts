/**
 * Agent access (ADR 0008, 0022): tokens for the MCP server at `/api/mcp`. Each token is bound
 * to the workspace it was created in. Agents read; with `canPropose` they can also add
 * proposals to triage. Nothing an agent sends executes directly.
 */
import { oc } from "@orpc/contract";
import { z } from "zod";

export const agentTokenSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** The token's first characters, e.g. `sbm_AbC1`. */
  prefix: z.string(),
  canPropose: z.boolean(),
  lastUsedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type AgentToken = z.infer<typeof agentTokenSchema>;

const agents = {
  tokens: oc
    .route({
      method: "GET",
      path: "/agents/tokens",
      tags: ["agents"],
      summary: "List this workspace's agent tokens",
    })
    .input(z.object({}))
    .output(z.array(agentTokenSchema)),
  /**
   * Creates a token for the current workspace. The token is returned once. Workspaces hidden
   * from search need `allowHidden: true`, so their contents never reach an agent by accident.
   */
  createToken: oc
    .route({
      method: "POST",
      path: "/agents/tokens",
      tags: ["agents"],
      summary: "Create an agent token",
    })
    .input(
      z.object({
        name: z.string().min(1).max(100),
        canPropose: z.boolean().default(false),
        allowHidden: z.boolean().optional(),
      }),
    )
    .output(z.object({ token: z.string(), item: agentTokenSchema })),
  deleteToken: oc
    .route({
      method: "DELETE",
      path: "/agents/tokens/{id}",
      tags: ["agents"],
      summary: "Revoke an agent token",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
};

export const agentsContract = { agents };
