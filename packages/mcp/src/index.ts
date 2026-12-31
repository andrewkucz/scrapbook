/**
 * The agent surface (ADR 0008, 0022): an MCP server over streamable HTTP at `/api/mcp`.
 * Stateless: each request resolves its bearer token to one workspace and gets a fresh server.
 * Reads are always available. With a token that can propose, writes become proposals in
 * triage — nothing an agent sends executes directly.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  type AgentIdentity,
  NotFoundError,
  ValidationError,
  WorkspaceScope,
  agentDestinations,
  agentProposals,
  agentRecord,
  agentTypes,
  getRecord,
  listRecords,
  proposeRecord,
  proposeSend,
  resolveAgentToken,
  typeByKey,
} from "@scrapbook/core";
import { type Database, schema } from "@scrapbook/db";
import type { FieldDef } from "@scrapbook/fields/defs";
import { filtersSchema } from "@scrapbook/fields/filters";
import { inArray } from "drizzle-orm";
import { z } from "zod";

export type McpDeps = {
  db: Database;
  /** Public app URL, for record links. */
  appUrl: string;
};

type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function ok(value: unknown): ToolResult {
  const structured =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : { result: value };
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
    structuredContent: structured,
  };
}

/** Expected failures (bad input, unknown ids) go back to the agent as tool errors. */
async function run(fn: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return ok(await fn());
  } catch (e) {
    if (e instanceof NotFoundError || e instanceof ValidationError) {
      return { content: [{ type: "text", text: e.message }], isError: true };
    }
    throw e;
  }
}

const READ = { readOnlyHint: true, openWorldHint: false } as const;
const PROPOSE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

export function createAgentServer(agent: AgentIdentity, deps: McpDeps): McpServer {
  const scope = new WorkspaceScope(deps.db, agent.workspace.id);
  const server = new McpServer(
    { name: "scrapbook", version: "1.0.0" },
    {
      instructions: [
        `Scrapbook is a personal system of record. This connection reads the "${agent.workspace.name}" workspace.`,
        "Call list_types first: each type lists its fields and a JSON Schema for record data.",
        agent.canPropose
          ? "You can't change anything directly. propose_record and propose_action add a proposal to the owner's triage; it happens only if they accept it."
          : "This connection is read-only.",
      ].join(" "),
    },
  );

  const typeKeys = async (ids: (string | null)[]) => {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    const rows = unique.length
      ? await scope.findMany(schema.typeDefs, { where: inArray(schema.typeDefs.id, unique) })
      : [];
    return new Map(rows.map((r) => [r.id, r.key]));
  };

  server.registerTool(
    "list_types",
    {
      title: "List types",
      description:
        "The workspace's record types: key, name, record count, fields (key, kind, choices) and a JSON Schema for each type's record data.",
      annotations: READ,
    },
    () => run(async () => ({ types: await agentTypes(scope) })),
  );

  server.registerTool(
    "search_records",
    {
      title: "Search records",
      description:
        "Records, optionally of one type (by key), matching a title search and filters. Sort by a field key or _title, _createdAt, _updatedAt, _position (the order the owner put them in).",
      inputSchema: {
        type: z.string().optional().describe("Type key from list_types"),
        query: z.string().max(200).optional().describe("Text the title contains"),
        filters: filtersSchema
          .optional()
          .describe(
            [
              "Conditions that must all match: {field, op, value}. `field` is a field key (needs `type`), _title, _createdAt or _updatedAt.",
              "Text: contains, notContains, eq, ne. Numbers and dates: eq, ne, lt, lte, gt, gte; days can be 2026-12-31, today or today-7.",
              "select, status: in, notIn. multiSelect, relation: in (any of), all, notIn; relations take record ids. geo: near {lat, lng, km}.",
              "Every kind: empty, notEmpty.",
            ].join(" "),
          ),
        sort: z.string().max(60).optional(),
        direction: z.enum(["asc", "desc"]).optional(),
        limit: z.number().int().min(1).max(50).optional(),
        offset: z.number().int().min(0).optional(),
      },
      annotations: READ,
    },
    (args) =>
      run(async () => {
        const type = args.type ? await typeByKey(scope, args.type) : null;
        // Matching or ordering by a hidden field would give its values away.
        const used = [args.sort, ...(args.filters ?? []).map((f) => f.field)];
        const hidden = (type?.fields as FieldDef[] | undefined)?.find(
          (f) => f.hidden && used.includes(f.key),
        );
        if (hidden) throw new ValidationError(`This type has no field "${hidden.key}"`);
        const res = await listRecords(scope, {
          typeId: type?.id,
          search: args.query,
          filters: args.filters,
          sort: args.sort ?? "_updatedAt",
          dir: args.direction ?? "desc",
          limit: args.limit ?? 20,
          offset: args.offset ?? 0,
        });
        const keys = await typeKeys(res.items.map((r) => r.typeId));
        return {
          total: res.total,
          records: res.items.map((r) =>
            agentRecord(r, r.typeId ? (keys.get(r.typeId) ?? null) : null, deps.appUrl),
          ),
        };
      }),
  );

  server.registerTool(
    "get_record",
    {
      title: "Get a record",
      description: "One record by id, with its data, linked records and external ids.",
      inputSchema: { id: z.uuid() },
      annotations: READ,
    },
    ({ id }) =>
      run(async () => {
        const r = await getRecord(scope, id);
        const keys = await typeKeys([r.typeId]);
        return agentRecord(r, r.typeId ? (keys.get(r.typeId) ?? null) : null, deps.appUrl);
      }),
  );

  if (!agent.canPropose) return server;

  const who = { tokenId: agent.tokenId, name: agent.name };

  server.registerTool(
    "list_destinations",
    {
      title: "List destinations",
      description: "Other apps records or URLs can be sent to (for propose_action).",
      annotations: READ,
    },
    () => run(async () => ({ destinations: await agentDestinations(scope) })),
  );

  server.registerTool(
    "propose_record",
    {
      title: "Propose a record",
      description:
        "Proposes a new record. It lands in the owner's triage and is created only if they accept it (possibly after editing). `data` is keyed by field key; see list_types for the schema.",
      inputSchema: {
        type: z.string().describe("Type key from list_types"),
        data: z.record(z.string(), z.unknown()),
        note: z.string().max(2_000).optional().describe("Why you're proposing it"),
      },
      annotations: PROPOSE,
    },
    (args) =>
      run(async () => {
        const item = await proposeRecord(scope, args, who);
        return {
          proposalId: item.id,
          status: item.status,
          issues: item.proposal?.kind === "record" ? item.proposal.issues : [],
          message: "Proposed. The owner will see it in triage.",
        };
      }),
  );

  server.registerTool(
    "propose_action",
    {
      title: "Propose sending to a destination",
      description:
        "Proposes sending a record (record_id) or a URL to a destination. It runs only if the owner accepts it in triage.",
      inputSchema: {
        destination_id: z.uuid(),
        record_id: z.uuid().optional(),
        url: z.url().optional(),
        note: z.string().max(2_000).optional(),
      },
      annotations: PROPOSE,
    },
    (args) =>
      run(async () => {
        const item = await proposeSend(
          scope,
          {
            destinationId: args.destination_id,
            recordId: args.record_id,
            url: args.url,
            note: args.note,
          },
          who,
        );
        return { proposalId: item.id, status: item.status, message: "Proposed." };
      }),
  );

  server.registerTool(
    "list_my_proposals",
    {
      title: "List my proposals",
      description:
        "Your recent proposals and what happened to them: triage (waiting), done (accepted), dismissed, failed.",
      inputSchema: { limit: z.number().int().min(1).max(50).optional() },
      annotations: READ,
    },
    ({ limit }) =>
      run(async () => ({ proposals: await agentProposals(scope, agent.tokenId, limit ?? 20) })),
  );

  return server;
}

function unauthorized(message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status: 401,
    headers: { "content-type": "application/json", "www-authenticate": 'Bearer realm="scrapbook"' },
  });
}

/** Handles one MCP HTTP request (POST; GET and DELETE answer 405 in stateless mode). */
export async function handleMcpRequest(request: Request, deps: McpDeps): Promise<Response> {
  const header = request.headers.get("authorization") ?? "";
  const token = /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim();
  if (!token) return unauthorized("Send an agent token: Authorization: Bearer sbm_…");
  const agent = await resolveAgentToken(deps.db, token);
  if (!agent) return unauthorized("Unknown or revoked agent token");

  const server = createAgentServer(agent, deps);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    // JSON responses are complete once returned; nothing streams after this.
    void server.close();
  }
}
