/** Pure helpers for the connectors, destinations and runs pages. */
import type { Action, ConnectorHealth, RunStatus, SecurityScheme } from "@scrapbook/contract";

type SecurityCredential = NonNullable<SecurityScheme["credential"]>;

// ---------- Runs ----------

export const RUN_STATUSES: RunStatus[] = ["queued", "running", "retrying", "succeeded", "failed"];

const PENDING = new Set<string>(["queued", "running", "retrying"]);

/** A run that hasn't reached a final state yet, so its page should keep polling. */
export function isPending(status: string): boolean {
  return PENDING.has(status);
}

export function parseRunStatus(value: unknown): RunStatus | undefined {
  return RUN_STATUSES.find((s) => s === value);
}

export type BadgeTone = "default" | "secondary" | "destructive" | "outline";

export function runStatusTone(status: string): BadgeTone {
  switch (status) {
    case "succeeded":
      return "default";
    case "failed":
      return "destructive";
    case "retrying":
      return "outline";
    default:
      return "secondary";
  }
}

export function healthTone(status: ConnectorHealth["status"]): BadgeTone {
  switch (status) {
    case "ok":
      return "default";
    case "failing":
      return "destructive";
    case "degraded":
      return "outline";
    case "idle":
      return "secondary";
  }
}

/** "820 ms", "4.2 s", "3 min 5 s". */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
  const m = Math.floor(s / 60);
  const rest = Math.round(s % 60);
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

// ---------- Actions ----------

/** Lower-case, whitespace-separated terms that all have to appear in the action's text. */
export function filterActions(actions: Action[], query: string): Action[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return actions;
  return actions.filter((a) => {
    const text = [
      a.id,
      a.title,
      a.description ?? "",
      a.http?.method ?? "",
      a.http?.path ?? "",
      ...(a.tags ?? []),
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((t) => text.includes(t));
  });
}

export const UNTAGGED = "Other";

/**
 * Actions grouped by their first tag, groups sorted by name (untagged last) and actions by
 * path then method, so related operations sit together.
 */
export function groupActions(actions: Action[]): { tag: string; actions: Action[] }[] {
  const groups = new Map<string, Action[]>();
  for (const a of actions) {
    const tag = a.tags?.[0] ?? UNTAGGED;
    groups.set(tag, [...(groups.get(tag) ?? []), a]);
  }
  const methodOrder = ["GET", "POST", "PUT", "PATCH", "DELETE"];
  const rank = (a: Action) => {
    const i = methodOrder.indexOf(a.http?.method.toUpperCase() ?? "");
    return i === -1 ? methodOrder.length : i;
  };
  return [...groups.entries()]
    .sort(([a], [b]) =>
      a === UNTAGGED ? 1 : b === UNTAGGED ? -1 : a.localeCompare(b, undefined, { numeric: true }),
    )
    .map(([tag, list]) => ({
      tag,
      actions: [...list].sort(
        (a, b) => (a.http?.path ?? a.id).localeCompare(b.http?.path ?? b.id) || rank(a) - rank(b),
      ),
    }));
}

/** The part of an action id after `kind:provider:`, e.g. `records.create`. */
export function shortActionId(id: string): string {
  const parts = id.split(":");
  return parts.length > 2 ? parts.slice(2).join(":") : id;
}

// ---------- JSON Schema summaries ----------

type Schema = Record<string, unknown>;

const isObject = (v: unknown): v is Schema => !!v && typeof v === "object" && !Array.isArray(v);

/** A short, readable type for a JSON Schema: `string (uuid)`, `string[]`, `"a" | "b"`, `object`. */
export function describeType(schema: unknown): string {
  if (!isObject(schema)) return "any";
  if (Array.isArray(schema.enum)) {
    return schema.enum.map((v) => JSON.stringify(v)).join(" | ");
  }
  if ("const" in schema) return JSON.stringify(schema.const);
  const union = (schema.anyOf ?? schema.oneOf) as unknown;
  if (Array.isArray(union)) {
    return [...new Set(union.map(describeType))].join(" | ");
  }
  if (Array.isArray(schema.allOf) && schema.allOf.length === 1)
    return describeType(schema.allOf[0]);
  const type = schema.type;
  if (Array.isArray(type)) return type.join(" | ");
  if (type === "array") {
    const item = describeType(schema.items);
    return item.includes(" ") ? `(${item})[]` : `${item}[]`;
  }
  if (typeof type === "string") {
    return typeof schema.format === "string" ? `${type} (${schema.format})` : type;
  }
  if (isObject(schema.properties)) return "object";
  return "any";
}

export type SchemaProperty = {
  name: string;
  type: string;
  required: boolean;
  description?: string;
  /** Nested properties of an object (or array of objects), one level deep at a time. */
  children: SchemaProperty[];
};

/** The properties of an object schema, required ones first, then by name. */
export function schemaProperties(schema: unknown, depth = 0): SchemaProperty[] {
  if (!isObject(schema) || !isObject(schema.properties) || depth > 4) return [];
  const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
  return Object.entries(schema.properties)
    .map(([name, prop]): SchemaProperty => {
      const p = isObject(prop) ? prop : {};
      const nested = p.type === "array" && isObject(p.items) ? p.items : p;
      return {
        name,
        type: describeType(p),
        required: required.has(name),
        description:
          typeof p.description === "string"
            ? p.description
            : typeof p.title === "string"
              ? p.title
              : undefined,
        children: schemaProperties(nested, depth + 1),
      };
    })
    .sort((a, b) => Number(b.required) - Number(a.required) || a.name.localeCompare(b.name));
}

// ---------- Pasted specs ----------

/** Parses a pasted OpenAPI document; the API needs a JSON object. */
export function parseSpecJson(
  text: string,
): { ok: true; spec: Record<string, unknown> } | { ok: false; error: string } {
  if (!text.trim()) return { ok: false, error: "Paste the spec's JSON" };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  if (!isObject(value)) return { ok: false, error: "The spec must be a JSON object" };
  if (!("openapi" in value) && !("swagger" in value)) {
    return { ok: false, error: 'This doesn\'t look like an OpenAPI document (no "openapi" key)' };
  }
  return { ok: true, spec: value };
}

/** An absolute http(s) URL, as `z.url()` on the API accepts for spec, base and sent URLs. */
export function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** How often lists and run pages poll while something is still pending. */
export const POLL_MS = 2000;

/** `refetchInterval` for run queries: poll while any run shown hasn't finished. */
export function pollWhilePending(runs: { status: string }[] | undefined): number | false {
  return runs?.some((r) => isPending(r.status)) ? POLL_MS : false;
}

// ---------- Account credentials ----------

export type CredentialOption =
  | {
      id: string;
      label: string;
      type: "apiKey";
      in: "header" | "query";
      name: string;
      fixed: boolean;
    }
  | { id: string; label: string; type: "bearer" }
  | { id: string; label: string; type: "basic" }
  | { id: string; label: string; type: "hmac" }
  | { id: string; label: string; type: "oauth2"; scopes: string[] };

/**
 * The ways to add an account for a connector: its spec's security schemes (an apiKey scheme
 * fixes where the key goes), then bearer, basic and a custom API key when the spec doesn't
 * already offer them. Webhook connectors offer an HMAC signing secret first.
 */
export function credentialOptions(
  schemes: { name: string; credential: SecurityCredential | null }[],
  kind: "openapi" | "webhook" = "openapi",
): CredentialOption[] {
  const out: CredentialOption[] = [];
  if (kind === "webhook") {
    out.push({ id: "hmac", label: "HMAC signing secret", type: "hmac" });
  }
  for (const s of schemes) {
    const c = s.credential;
    if (!c) continue;
    const id = `scheme:${s.name}`;
    if (c.type === "apiKey") {
      out.push({
        id,
        label: `${s.name}: API key in ${c.in} "${c.name}"`,
        type: "apiKey",
        in: c.in,
        name: c.name,
        fixed: true,
      });
    } else if (c.type === "oauth2") {
      out.push({ id, label: `${s.name}: OAuth`, type: "oauth2", scopes: c.scopes });
    } else {
      out.push({
        id,
        label: `${s.name}: ${c.type === "bearer" ? "bearer token" : "basic auth"}`,
        type: c.type,
      });
    }
  }
  if (!out.some((o) => o.type === "bearer")) {
    out.push({ id: "bearer", label: "Bearer token", type: "bearer" });
  }
  if (!out.some((o) => o.type === "basic")) {
    out.push({ id: "basic", label: "Basic auth (username and password)", type: "basic" });
  }
  out.push({
    id: "apiKey",
    label: "API key (choose header or query parameter)",
    type: "apiKey",
    in: "header",
    name: "",
    fixed: false,
  });
  return out;
}

// ---------- Runs page search params ----------

export type RunsSearch = {
  status?: RunStatus;
  destinationId?: string;
  provider?: string;
  recordId?: string;
  page?: number;
};

export const RUNS_PAGE_SIZE = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseRunsSearch(s: Record<string, unknown>): RunsSearch {
  const page = Number(s.page);
  return {
    status: parseRunStatus(s.status),
    destinationId:
      typeof s.destinationId === "string" && UUID.test(s.destinationId)
        ? s.destinationId
        : undefined,
    provider: typeof s.provider === "string" && s.provider ? s.provider : undefined,
    recordId: typeof s.recordId === "string" && UUID.test(s.recordId) ? s.recordId : undefined,
    page: Number.isInteger(page) && page > 0 ? page : undefined,
  };
}

export function runsListInput(s: RunsSearch) {
  return {
    status: s.status,
    destinationId: s.destinationId,
    provider: s.provider,
    recordId: s.recordId,
    limit: RUNS_PAGE_SIZE,
    offset: (s.page ?? 0) * RUNS_PAGE_SIZE,
  };
}
