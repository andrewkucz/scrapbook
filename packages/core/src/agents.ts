/**
 * Agents (ADR 0008, 0022). Tokens bound to one workspace, the read model the MCP server
 * exposes, and proposals: an agent's write becomes an inbox item in triage, and nothing
 * happens until a person accepts it.
 */
import { createHash, randomBytes } from "node:crypto";

import type { AgentToken, InboxItem, Proposal, RecordItem } from "@scrapbook/contract";
import { type Database, schema } from "@scrapbook/db";
import {
  type FieldDef,
  type TypeSettings,
  normalizeRecordData,
  recordJsonSchema,
  titleFieldOf,
  validateRecordData,
} from "@scrapbook/fields";
import { and, count, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";

import { NotFoundError, ValidationError } from "./errors";
import { getInboxItem } from "./inbox";
import { getRecord } from "./records";
import { WorkspaceScope } from "./scope";

export const AGENT_TOKEN_PREFIX = "sbm_";

type TokenRow = typeof schema.agentTokens.$inferSelect;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

function toToken(row: TokenRow): AgentToken {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    canPropose: row.canPropose,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listAgentTokens(scope: WorkspaceScope): Promise<AgentToken[]> {
  const rows = await scope.findMany(schema.agentTokens, {
    orderBy: desc(schema.agentTokens.createdAt),
  });
  return rows.map(toToken);
}

export async function createAgentToken(
  scope: WorkspaceScope,
  userId: string,
  input: { name: string; canPropose?: boolean; allowHidden?: boolean },
): Promise<{ token: string; item: AgentToken }> {
  const [ws] = await scope.db
    .select()
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, scope.workspaceId));
  if (!ws) throw new NotFoundError("Workspace not found");
  if (ws.settings.hiddenFromSearch && !input.allowHidden) {
    throw new ValidationError(
      `"${ws.name}" is hidden from search. Confirm to give an agent access to it anyway.`,
      [{ field: "allowHidden", message: "Confirm access to a hidden workspace" }],
    );
  }
  const token = AGENT_TOKEN_PREFIX + randomBytes(32).toString("base64url");
  const row = await scope.insert(schema.agentTokens, {
    userId,
    name: input.name.trim(),
    prefix: token.slice(0, AGENT_TOKEN_PREFIX.length + 6),
    tokenHash: hashToken(token),
    canPropose: input.canPropose ?? false,
  });
  return { token, item: toToken(row) };
}

export async function deleteAgentToken(scope: WorkspaceScope, id: string): Promise<boolean> {
  if (!(await scope.delete(schema.agentTokens, id))) throw new NotFoundError("Token not found");
  return true;
}

export type AgentIdentity = {
  tokenId: string;
  name: string;
  userId: string;
  workspace: { id: string; key: string; name: string };
  canPropose: boolean;
};

/** Looks a bearer token up (the only cross-workspace query here: by hash, before a scope). */
export async function resolveAgentToken(
  db: Database,
  token: string | null | undefined,
): Promise<AgentIdentity | null> {
  if (!token?.startsWith(AGENT_TOKEN_PREFIX)) return null;
  const [row] = await db
    .select({ token: schema.agentTokens, ws: schema.workspaces })
    .from(schema.agentTokens)
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.agentTokens.workspaceId))
    .where(eq(schema.agentTokens.tokenHash, hashToken(token)));
  if (!row) return null;
  // Throttled: one write a minute is enough to show "last used".
  const last = row.token.lastUsedAt?.getTime() ?? 0;
  if (Date.now() - last > 60_000) {
    await new WorkspaceScope(db, row.ws.id).update(schema.agentTokens, row.token.id, {
      lastUsedAt: new Date(),
    });
  }
  return {
    tokenId: row.token.id,
    name: row.token.name,
    userId: row.token.userId,
    workspace: { id: row.ws.id, key: row.ws.key, name: row.ws.name },
    canPropose: row.token.canPropose,
  };
}

// ---------- Read model ----------

export type AgentType = {
  key: string;
  name: string;
  description: string | null;
  records: number;
  /** Key of the field that is each record's title, and its text in a list. */
  displayField: string | null;
  fields: {
    key: string;
    name: string;
    kind: string;
    description?: string;
    required?: boolean;
    choices?: string[];
  }[];
  /** JSON Schema for a record's `data`. */
  schema: Record<string, unknown>;
};

export async function agentTypes(scope: WorkspaceScope): Promise<AgentType[]> {
  const [types, counts] = await Promise.all([
    scope.findMany(schema.typeDefs, { orderBy: schema.typeDefs.name }),
    scope.db
      .select({ typeId: schema.records.typeId, n: count() })
      .from(schema.records)
      .where(scope.where(schema.records, isNull(schema.records.deletedAt)))
      .groupBy(schema.records.typeId),
  ]);
  return types.map((t) => {
    const fields = (t.fields as FieldDef[]).filter((f) => !f.hidden);
    const settings = t.settings as TypeSettings;
    return {
      key: t.key,
      name: t.name,
      description: settings.description ?? null,
      records: counts.find((c) => c.typeId === t.id)?.n ?? 0,
      displayField: titleFieldOf(fields, settings)?.key ?? null,
      fields: fields.map((f) => ({
        key: f.key,
        name: f.name,
        kind: f.kind,
        ...(f.description ? { description: f.description } : {}),
        ...(f.required ? { required: true } : {}),
        ...("choices" in f.options ? { choices: f.options.choices.map((c) => c.key) } : {}),
      })),
      schema: recordJsonSchema(fields),
    };
  });
}

export async function typeByKey(scope: WorkspaceScope, key: string) {
  const [row] = await scope.findMany(schema.typeDefs, {
    where: eq(schema.typeDefs.key, key),
    limit: 1,
  });
  if (!row) throw new NotFoundError(`No type with key "${key}"`);
  return row;
}

/** What an agent sees of a record: data keyed by field key, plus linked titles. */
export function agentRecord(r: RecordItem, typeKey: string | null, appUrl: string) {
  return {
    id: r.id,
    type: typeKey,
    title: r.title,
    data: r.data,
    links: r.relations,
    externalRefs: r.externalRefs.map((x) => ({
      provider: x.provider,
      id: x.externalId,
      url: x.url,
    })),
    valid: r.valid,
    url: `${appUrl.replace(/\/$/, "")}/records/${r.id}`,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export async function agentDestinations(scope: WorkspaceScope) {
  const rows = await scope.findMany(schema.destinations, { orderBy: schema.destinations.name });
  return rows.map((d) => ({ id: d.id, name: d.name, action: d.actionId }));
}

// ---------- Proposals ----------

type ProposalSource = { tokenId: string; name: string };

async function insertProposal(
  scope: WorkspaceScope,
  proposal: Proposal,
  input: { title: string | null; url: string | null; note?: string | null },
  agent: ProposalSource,
): Promise<InboxItem> {
  const row = await scope.insert(schema.inboxItems, {
    url: input.url,
    normalizedUrl: input.url,
    text: input.note?.trim() || null,
    source: { kind: "agent", agent: agent.name, tokenId: agent.tokenId },
    status: "triage",
    signals: input.title ? { title: input.title } : {},
    proposal,
  });
  return getInboxItem(scope, row.id);
}

export async function proposeRecord(
  scope: WorkspaceScope,
  input: { type: string; data: Record<string, unknown>; note?: string | null },
  agent: ProposalSource,
): Promise<InboxItem> {
  const type = await typeByKey(scope, input.type);
  const fields = type.fields as FieldDef[];
  const known = new Set(fields.map((f) => f.key));
  const unknown = Object.keys(input.data).filter((k) => !known.has(k));
  if (unknown.length) {
    throw new ValidationError(`Unknown fields for "${type.key}": ${unknown.join(", ")}`);
  }
  // Relations need record ids the agent can't be trusted to pick; keep proposals to values.
  const relation = fields.find((f) => f.kind === "relation" && f.key in input.data);
  if (relation) throw new ValidationError(`Relation fields can't be proposed ("${relation.key}")`);
  const data = normalizeRecordData(fields, input.data);
  const issues = validateRecordData(fields, data);
  const titleField = titleFieldOf(fields, type.settings as TypeSettings);
  const title = titleField ? data[titleField.key] : null;
  const url = Object.values(data).find(
    (v): v is string => typeof v === "string" && /^https?:\/\//.test(v),
  );
  return insertProposal(
    scope,
    { kind: "record", typeId: type.id, typeName: type.name, data, issues },
    {
      title: typeof title === "string" && title ? title : `New ${type.name}`,
      url: url ?? null,
      note: input.note,
    },
    agent,
  );
}

export async function proposeSend(
  scope: WorkspaceScope,
  input: {
    destinationId: string;
    recordId?: string | null;
    url?: string | null;
    note?: string | null;
  },
  agent: ProposalSource,
): Promise<InboxItem> {
  const dest = await scope.findById(schema.destinations, input.destinationId);
  if (!dest) throw new NotFoundError("Destination not found");
  if (!input.recordId === !input.url) throw new ValidationError("Send a record or a URL");
  let title: string | null = input.url ?? null;
  if (input.recordId) title = (await getRecord(scope, input.recordId)).title;
  return insertProposal(
    scope,
    {
      kind: "send",
      destinationId: dest.id,
      destinationName: dest.name,
      recordId: input.recordId ?? null,
      url: input.url ?? null,
    },
    { title: `${title ?? "Record"} → ${dest.name}`, url: input.url ?? null, note: input.note },
    agent,
  );
}

/** Proposal items an agent can check on (its own, most recent first). */
export async function agentProposals(scope: WorkspaceScope, tokenId: string, limit = 20) {
  const items = schema.inboxItems;
  const rows = await scope.findMany(items, {
    where: and(isNotNull(items.proposal), sql`${items.source}->>'tokenId' = ${tokenId}`),
    orderBy: desc(items.createdAt),
    limit,
  });
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    title: (r.signals as { title?: string }).title ?? null,
    recordId: r.recordId,
    runId: r.runId,
    error: r.error,
    createdAt: r.createdAt.toISOString(),
  }));
}
