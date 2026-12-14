/** Pure helpers for agent access: tokens, MCP connection details and proposals (ADR 0022). */
import type { InboxItem, Proposal } from "@scrapbook/contract";
import { type FieldDef, isEmptyValue } from "@scrapbook/fields/defs";

import { formatAge } from "./inbox";

// ---------- Connection ----------

export const MCP_PATH = "/api/mcp";

export function mcpUrl(origin: string): string {
  return `${origin.replace(/\/$/, "")}${MCP_PATH}`;
}

/** One MCP server entry per workspace token, e.g. `scrapbook-home`. */
export function mcpServerName(workspaceKey: string): string {
  return `scrapbook-${workspaceKey}`;
}

/** A generic `mcpServers` config (streamable HTTP with a bearer header), as pretty JSON. */
export function mcpClientConfig(input: {
  origin: string;
  workspaceKey: string;
  token: string;
}): string {
  return JSON.stringify(
    {
      mcpServers: {
        [mcpServerName(input.workspaceKey)]: {
          url: mcpUrl(input.origin),
          headers: { Authorization: `Bearer ${input.token}` },
        },
      },
    },
    null,
    2,
  );
}

/** Placeholder shown where the token goes once it's no longer available. */
export const TOKEN_PLACEHOLDER = "<token>";

// ---------- Proposals ----------

/** The agent's name for items an agent proposed, else null. */
export function agentName(source: Record<string, unknown>): string | null {
  if (source.kind !== "agent") return null;
  return typeof source.agent === "string" && source.agent ? source.agent : "agent";
}

export function isProposal(
  item: Pick<InboxItem, "proposal">,
): item is Pick<InboxItem, "proposal"> & { proposal: Proposal } {
  return item.proposal !== null;
}

/** The client-side "Proposals" filter over a loaded page of items. */
export function filterProposals<T extends Pick<InboxItem, "proposal">>(
  items: T[],
  only: boolean,
): T[] {
  return only ? items.filter((i) => i.proposal !== null) : items;
}

/** Distinct types of the record proposals among `items`, to load with the page. */
export function proposalTypeIds(items: Pick<InboxItem, "proposal">[]): string[] {
  return [
    ...new Set(items.flatMap((i) => (i.proposal?.kind === "record" ? [i.proposal.typeId] : []))),
  ];
}

type Issue = { field: string | null; message: string };

export type ProposalRow = { field: FieldDef; value: unknown; issues: string[] };

/**
 * A record proposal as rows for a read-only table: fields with a value or an issue, in the
 * type's order. Issues for no field (or a field the type no longer has) come back separately.
 */
export function proposalRows(
  fields: FieldDef[],
  data: Record<string, unknown>,
  issues: Issue[],
): { rows: ProposalRow[]; otherIssues: string[] } {
  const keys = new Set(fields.map((f) => f.key));
  const rows = fields
    .map((field) => ({
      field,
      value: data[field.key],
      issues: issues.filter((i) => i.field === field.key).map((i) => i.message),
    }))
    .filter((r) => !isEmptyValue(r.value) || r.issues.length > 0);
  const otherIssues = issues
    .filter((i) => !i.field || !keys.has(i.field))
    .map((i) => (i.field ? `${i.field}: ${i.message}` : i.message));
  return { rows, otherIssues };
}

/** Form values for "Edit & accept": every field, prefilled from the proposal. */
export function proposalFormValues(
  fields: FieldDef[],
  data: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    fields.map((f) => [f.key, f.kind === "relation" ? (data[f.key] ?? []) : (data[f.key] ?? null)]),
  );
}

/** The edited data to accept with: empty values dropped, as a new record would be created. */
export function proposalPayload(
  fields: FieldDef[],
  values: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    fields.filter((f) => !isEmptyValue(values[f.key])).map((f) => [f.key, values[f.key]]),
  );
}

// ---------- Tokens ----------

/** "never", "just now", "5 min ago", "3 h ago", "2 d ago", then the date. */
export function lastUsedLabel(iso: string | null, now: number = Date.now()): string {
  if (!iso) return "never";
  const age = formatAge(iso, now);
  return /^\d+ (min|h|d)$/.test(age) ? `${age} ago` : age;
}
