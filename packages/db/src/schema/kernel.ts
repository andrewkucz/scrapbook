/**
 * Kernel tables (ADR 0004). These are the only tables Drizzle manages besides auth.
 * Domain data never gets its own table: records keep it as JSONB keyed by field key.
 *
 * Every row carries `workspace_id`. Isolation is enforced by the data-access layer in
 * `@scrapbook/core`, not by RLS (ADR 0007).
 */
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { user } from "./auth";

const tsvector = customType<{ data: string }>({
  dataType: () => "tsvector",
});

const id = () =>
  uuid("id")
    .primaryKey()
    .default(sql`uuidv7()`);

const timestamps = () => ({
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

const workspaceId = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });

/** Per-workspace settings (ADR 0007). */
export type WorkspaceSettings = {
  /** AI (classifier LLM step) allowed in this workspace. NSFW workspaces default to off. */
  aiEnabled?: boolean;
  /** Excluded from cross-workspace search. */
  hiddenFromSearch?: boolean;
  /** First-time seed data (e.g. traits) has been created. */
  seeded?: boolean;
  /** LLM picks at or above this confidence apply without triage (default 0.6). */
  autoApplyThreshold?: number;
  /** Rule suggestions the user dismissed (`host:<host>→<routeId>`). */
  dismissedRuleSuggestions?: string[];
  /** Scheduled whole-workspace export (ADR 0023). */
  exportSchedule?: "off" | "daily" | "weekly";
  /** How many scheduled exports to keep (default 7). */
  exportKeep?: number;
  /** Email intake (ADR 0028): purposes whose emails become one item per link (default `save`). */
  emailSplitPurposes?: string[];
  /** Email intake: only these senders (`a@b.c` or `*@b.c`); empty = anyone. */
  emailAllowedSenders?: string[];
};

export const workspaces = pgTable(
  "workspaces",
  {
    id: id(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    name: text("name").notNull(),
    icon: text("icon"),
    position: integer("position").notNull().default(0),
    settings: jsonb("settings").$type<WorkspaceSettings>().notNull().default({}),
    ...timestamps(),
  },
  // Globally unique: the key names the workspace's Postgres schema (`ws_<key>`).
  (t) => [uniqueIndex("workspaces_key_uq").on(t.key)],
);

export const typeDefs = pgTable(
  "type_defs",
  {
    id: id(),
    workspaceId: workspaceId(),
    key: text("key").notNull(),
    name: text("name").notNull(),
    icon: text("icon"),
    version: integer("version").notNull().default(1),
    /** Our own field list: the source of truth for JSON Schema, forms, OpenAPI, views. */
    fields: jsonb("fields").$type<unknown[]>().notNull().default([]),
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    ...timestamps(),
  },
  (t) => [uniqueIndex("type_defs_ws_key_uq").on(t.workspaceId, t.key)],
);

/** Reusable bundles of fields, copied into a type when it is created (copy-on-create). */
export const traits = pgTable(
  "traits",
  {
    id: id(),
    workspaceId: workspaceId(),
    key: text("key").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    version: integer("version").notNull().default(1),
    fields: jsonb("fields").$type<unknown[]>().notNull().default([]),
    ...timestamps(),
  },
  (t) => [uniqueIndex("traits_ws_key_uq").on(t.workspaceId, t.key)],
);

export const records = pgTable(
  "records",
  {
    id: id(),
    workspaceId: workspaceId(),
    /** NULL = untyped capture. */
    typeId: uuid("type_id").references(() => typeDefs.id, { onDelete: "restrict" }),
    /** Keyed by field key. Unknown keys are preserved. */
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    title: text("title"),
    search: tsvector("search").generatedAlwaysAs(sql`to_tsvector('simple', coalesce(title, ''))`),
    source: jsonb("source").$type<Record<string, unknown>>(),
    valid: boolean("valid").notNull().default(true),
    issues: jsonb("issues").$type<unknown[]>().notNull().default([]),
    ...timestamps(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    index("records_ws_type_idx").on(t.workspaceId, t.typeId),
    index("records_data_gin").using("gin", t.data),
    index("records_search_gin").using("gin", t.search),
  ],
);

/** Relations, backlinks and ordering. Never store record ids inside JSONB. */
export const links = pgTable(
  "links",
  {
    id: id(),
    workspaceId: workspaceId(),
    fromId: uuid("from_id")
      .notNull()
      .references(() => records.id, { onDelete: "cascade" }),
    toId: uuid("to_id")
      .notNull()
      .references(() => records.id, { onDelete: "cascade" }),
    fieldKey: text("field_key").notNull(),
    position: doublePrecision("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("links_from_idx").on(t.workspaceId, t.fromId, t.fieldKey),
    index("links_to_idx").on(t.workspaceId, t.toId),
  ],
);

/** Dedupe, enrichment, import and sync handles: (provider, external id) → record. */
export const externalRefs = pgTable(
  "external_refs",
  {
    id: id(),
    workspaceId: workspaceId(),
    recordId: uuid("record_id")
      .notNull()
      .references(() => records.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    externalId: text("external_id").notNull(),
    url: text("url"),
    /** `field` (from an externalRef field value) or `action` (created by a destination). */
    origin: text("origin").notNull().default("field"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("external_refs_ws_provider_id_uq").on(t.workspaceId, t.provider, t.externalId),
    index("external_refs_record_idx").on(t.recordId),
  ],
);

/** Encrypted credentials for one external system (ADR 0007, 0012). */
export const accounts = pgTable(
  "accounts",
  {
    id: id(),
    workspaceId: workspaceId(),
    provider: text("provider").notNull(),
    label: text("label").notNull(),
    /** Credential discriminator (`apiKey`, `bearer`, `oauth2`, `basic`). */
    credentialType: text("credential_type").notNull(),
    /** AES-256-GCM ciphertext of the credential JSON. Never returned by the API. */
    credentials: text("credentials").notNull(),
    scopes: text("scopes").array().notNull().default([]),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [index("accounts_ws_provider_idx").on(t.workspaceId, t.provider)],
);

/**
 * A connector instance (ADR 0009), e.g. one OpenAPI spec. `provider` is the key accounts,
 * action ids (`openapi:<provider>:<operationId>`) and external refs use.
 */
export const connectors = pgTable(
  "connectors",
  {
    id: id(),
    workspaceId: workspaceId(),
    provider: text("provider").notNull(),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    /** Kind-specific config, e.g. `{specUrl, baseUrl}` for `openapi`. */
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    /** Cached spec (openapi). Reloaded on demand, so the connector works when the source is down. */
    spec: jsonb("spec").$type<Record<string, unknown>>(),
    specLoadedAt: timestamp("spec_loaded_at", { withTimezone: true }),
    specError: text("spec_error"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("connectors_ws_provider_uq").on(t.workspaceId, t.provider)],
);

/** `ActionContext.state`: small key/value store per (workspace, account, action). */
export const connectorState = pgTable(
  "connector_state",
  {
    id: id(),
    workspaceId: workspaceId(),
    /** `<accountId or "-">:<actionId>` */
    scope: text("scope").notNull(),
    key: text("key").notNull(),
    value: jsonb("value"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("connector_state_uq").on(t.workspaceId, t.scope, t.key)],
);

export const destinations = pgTable("destinations", {
  id: id(),
  workspaceId: workspaceId(),
  name: text("name").notNull(),
  actionId: text("action_id").notNull(),
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "restrict" }),
  /** JSONata expression: `{url, record, workspace}` → action input. */
  mapping: text("mapping").notNull(),
  /** Optional JSONata expression: `{output, input, record, url}` → `{id, url}` of the created item. */
  resultMap: text("result_map"),
  /** Records of this type offer the destination; null = any record or a bare URL. */
  typeId: uuid("type_id").references(() => typeDefs.id, { onDelete: "set null" }),
  requireApproval: boolean("require_approval").notNull().default(true),
  ...timestamps(),
});

/** One invocation of a destination's action: the job log. */
export const actionRuns = pgTable(
  "action_runs",
  {
    id: id(),
    workspaceId: workspaceId(),
    destinationId: uuid("destination_id").references(() => destinations.id, {
      onDelete: "set null",
    }),
    /** Kept so the log still names it after the destination is deleted. */
    destinationName: text("destination_name"),
    actionId: text("action_id").notNull(),
    provider: text("provider").notNull(),
    accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
    recordId: uuid("record_id").references(() => records.id, { onDelete: "set null" }),
    /** Set when an automation trigger started it. */
    triggerId: uuid("trigger_id").references((): AnyPgColumn => triggers.id, {
      onDelete: "set null",
    }),
    /** Set when an inbox decision started it; a final failure flags the item. */
    inboxItemId: uuid("inbox_item_id").references((): AnyPgColumn => inboxItems.id, {
      onDelete: "set null",
    }),
    /** What started it: `{kind: "record"}`, `{kind: "url", url}`. */
    trigger: jsonb("trigger").$type<Record<string, unknown>>().notNull(),
    /** queued | running | retrying | succeeded | failed */
    status: text("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(4),
    input: jsonb("input"),
    output: jsonb("output"),
    error: text("error"),
    httpStatus: integer("http_status"),
    refId: text("ref_id"),
    refUrl: text("ref_url"),
    log: jsonb("log").$type<unknown[]>().notNull().default([]),
    jobId: text("job_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
  },
  (t) => [
    index("action_runs_ws_created_idx").on(t.workspaceId, t.createdAt),
    index("action_runs_destination_idx").on(t.destinationId),
    index("action_runs_record_idx").on(t.recordId),
  ],
);

/** Routes are the classifier's label set. Groups have children; the classifier ends on a leaf. */
export const routes = pgTable(
  "routes",
  {
    id: id(),
    workspaceId: workspaceId(),
    parentId: uuid("parent_id").references((): AnyPgColumn => routes.id, {
      onDelete: "cascade",
    }),
    key: text("key").notNull(),
    label: text("label").notNull(),
    description: text("description"),
    examples: jsonb("examples").$type<string[]>().notNull().default([]),
    typeId: uuid("type_id").references(() => typeDefs.id, { onDelete: "set null" }),
    destinationId: uuid("destination_id").references(() => destinations.id, {
      onDelete: "set null",
    }),
    /** JSONata `{url, signals, item}` → record data; null = automatic. */
    recordMap: text("record_map"),
    /** Per-route override of the LLM auto-apply threshold. */
    autoApplyThreshold: doublePrecision("auto_apply_threshold"),
    position: integer("position").notNull().default(0),
    ...timestamps(),
  },
  (t) => [uniqueIndex("routes_ws_key_uq").on(t.workspaceId, t.key)],
);

export type RuleOutcome =
  | { kind: "route"; routeId: string }
  | { kind: "narrow"; routeIds: string[] };

/** Deterministic, user-configured, always auto-applied. */
export const rules = pgTable(
  "rules",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text("name").notNull(),
    priority: integer("priority").notNull().default(0),
    /** JSONata condition over { url, host, path, signals, source }. */
    condition: text("condition").notNull(),
    outcome: jsonb("outcome").$type<RuleOutcome>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    ...timestamps(),
  },
  (t) => [index("rules_ws_priority_idx").on(t.workspaceId, t.priority)],
);

export const inboxItems = pgTable(
  "inbox_items",
  {
    id: id(),
    workspaceId: workspaceId(),
    url: text("url"),
    normalizedUrl: text("normalized_url"),
    text: text("text"),
    /** Where it came from: { kind: 'web' | 'share' | 'api' | ..., ... }. */
    source: jsonb("source").$type<Record<string, unknown>>().notNull().default({}),
    /** `new` → `classified` → `triage` → `done` | `failed`. */
    status: text("status").notNull().default("new"),
    signals: jsonb("signals").$type<Record<string, unknown>>().notNull().default({}),
    /** Leaf route ids left after rules. */
    candidates: jsonb("candidates").$type<string[]>().notNull().default([]),
    /** The classifier's pick: `{routeId, confidence, reason, decidedBy, ruleId, needsApproval}`. */
    suggestion: jsonb("suggestion").$type<Record<string, unknown>>(),
    routeId: uuid("route_id").references(() => routes.id, { onDelete: "set null" }),
    recordId: uuid("record_id").references(() => records.id, { onDelete: "set null" }),
    runId: uuid("run_id").references((): AnyPgColumn => actionRuns.id, { onDelete: "set null" }),
    duplicateOfId: uuid("duplicate_of_id").references((): AnyPgColumn => inboxItems.id, {
      onDelete: "set null",
    }),
    /** `{id, name, ruleName}` when a rule in another of the owner's workspaces matched. */
    otherWorkspace: jsonb("other_workspace").$type<Record<string, unknown>>(),
    error: text("error"),
    result: jsonb("result").$type<Record<string, unknown>>(),
    /** An agent's proposal (ADR 0022): `{kind: 'record' | 'send', ...}`. Never classified. */
    proposal: jsonb("proposal").$type<Record<string, unknown>>(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    index("inbox_items_ws_status_idx").on(t.workspaceId, t.status),
    index("inbox_items_ws_url_idx").on(t.workspaceId, t.normalizedUrl),
  ],
);

export const decisionLog = pgTable(
  "decision_log",
  {
    id: id(),
    workspaceId: workspaceId(),
    inboxItemId: uuid("inbox_item_id").references(() => inboxItems.id, { onDelete: "set null" }),
    signals: jsonb("signals").$type<Record<string, unknown>>().notNull().default({}),
    candidates: jsonb("candidates").$type<string[]>().notNull().default([]),
    /** { routeId, confidence, reason } from the LLM step, if it ran. */
    suggestion: jsonb("suggestion").$type<Record<string, unknown>>(),
    model: text("model"),
    /** `rule` | `llm` | `user`. */
    decidedBy: text("decided_by").notNull(),
    ruleId: uuid("rule_id").references(() => rules.id, { onDelete: "set null" }),
    finalRouteId: uuid("final_route_id").references(() => routes.id, { onDelete: "set null" }),
    /** `route` | `save` | `dismiss` | `triage` (sent to triage: no final route yet). */
    finalKind: text("final_kind").notNull().default("route"),
    aiCallId: uuid("ai_call_id").references((): AnyPgColumn => aiCalls.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("decision_log_ws_created_idx").on(t.workspaceId, t.createdAt)],
);

export const views = pgTable(
  "views",
  {
    id: id(),
    workspaceId: workspaceId(),
    typeId: uuid("type_id").references(() => typeDefs.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    position: integer("position").notNull().default(0),
    ...timestamps(),
  },
  (t) => [index("views_ws_type_idx").on(t.workspaceId, t.typeId)],
);

/** Every AI call, with its input and output (ADR 0002). */
export const aiCalls = pgTable(
  "ai_calls",
  {
    id: id(),
    workspaceId: workspaceId(),
    /** e.g. `classify` */
    purpose: text("purpose").notNull(),
    model: text("model").notNull(),
    request: jsonb("request").notNull(),
    response: jsonb("response"),
    error: text("error"),
    durationMs: integer("duration_ms"),
    usage: jsonb("usage"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("ai_calls_ws_created_idx").on(t.workspaceId, t.createdAt)],
);

/** A replay of hand-made decisions against a model (the classifier eval harness). */
export const classifierEvals = pgTable(
  "classifier_evals",
  {
    id: id(),
    workspaceId: workspaceId(),
    model: text("model").notNull(),
    /** queued | running | done | failed */
    status: text("status").notNull().default("queued"),
    threshold: doublePrecision("threshold").notNull(),
    /** Decision log ids to replay, fixed when the eval starts. */
    decisionIds: jsonb("decision_ids").$type<string[]>().notNull().default([]),
    /** One entry per replayed decision. */
    cases: jsonb("cases").$type<Record<string, unknown>[]>().notNull().default([]),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("classifier_evals_ws_created_idx").on(t.workspaceId, t.createdAt)],
);

/**
 * Automation: when a record of `type_id` comes to match `condition` (JSONata over
 * `{record, previous, workspace}`), send it to `destination_id`. Edge-triggered.
 */
export const triggers = pgTable(
  "triggers",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text("name").notNull(),
    typeId: uuid("type_id")
      .notNull()
      .references(() => typeDefs.id, { onDelete: "cascade" }),
    condition: text("condition").notNull(),
    destinationId: uuid("destination_id")
      .notNull()
      .references(() => destinations.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(true),
    ...timestamps(),
  },
  (t) => [index("triggers_ws_type_idx").on(t.workspaceId, t.typeId)],
);

/**
 * Tokens for agents (MCP, ADR 0022). Each is bound to one workspace; only a SHA-256 of the
 * token is stored. `canPropose` lets the agent add proposals to triage; reads are always on.
 */
export const agentTokens = pgTable(
  "agent_tokens",
  {
    id: id(),
    workspaceId: workspaceId(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** First characters of the token, to tell tokens apart in the UI. */
    prefix: text("prefix").notNull(),
    tokenHash: text("token_hash").notNull(),
    canPropose: boolean("can_propose").notNull().default(false),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [uniqueIndex("agent_tokens_hash_uq").on(t.tokenHash)],
);

/**
 * Importers (ADR 0023): a CSV → type mapping, re-runnable. `matchField` makes re-runs update
 * the record a row already produced instead of adding a duplicate.
 */
export const importers = pgTable(
  "importers",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text("name").notNull(),
    typeId: uuid("type_id")
      .notNull()
      .references(() => typeDefs.id, { onDelete: "cascade" }),
    /** `csv` | `json` | `api` (ADR 0029). */
    format: text("format").notNull().default("csv"),
    /** JSONata over `{row, index, file}` → record data keyed by field key. */
    mapping: text("mapping").notNull(),
    /** Field key whose value identifies a row's record across runs. */
    matchField: text("match_field"),
    /** JSON and API: JSONata selecting the array of rows from the document. */
    rowsPath: text("rows_path"),
    /** API: `{url, headers}` fetched with GET on each run. */
    /** `api`: `{url, headers}`. `site`: `{site, capability, input}` (ADR 0035). */
    source: jsonb("source").$type<{
      url?: string;
      headers?: Record<string, string>;
      site?: string;
      capability?: string;
      input?: Record<string, unknown>;
    }>(),
    /** API: credentials, applied like connector requests. */
    accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
    /** API: `off` | `hourly` | `daily`. */
    schedule: text("schedule").notNull().default("off"),
    ...timestamps(),
  },
  (t) => [index("importers_ws_idx").on(t.workspaceId)],
);

export const importRuns = pgTable(
  "import_runs",
  {
    id: id(),
    workspaceId: workspaceId(),
    importerId: uuid("importer_id")
      .notNull()
      .references(() => importers.id, { onDelete: "cascade" }),
    filename: text("filename"),
    /** queued → running → done | failed. */
    status: text("status").notNull().default("queued"),
    total: integer("total").notNull().default(0),
    created: integer("created").notNull().default(0),
    updated: integer("updated").notNull().default(0),
    unchanged: integer("unchanged").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    /** Rows that saved with validation issues (lenient). */
    invalid: integer("invalid").notNull().default(0),
    /** First problems: `{row, message}`. */
    errors: jsonb("errors").$type<{ row: number; message: string }[]>().notNull().default([]),
    /** The uploaded file, kept until the run finishes. */
    input: text("input"),
    error: text("error"),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [index("import_runs_ws_importer_idx").on(t.workspaceId, t.importerId)],
);

/** Exporters: a type → file mapping (e.g. another app's import CSV). Run on demand. */
export const exporters = pgTable(
  "exporters",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text("name").notNull(),
    typeId: uuid("type_id")
      .notNull()
      .references(() => typeDefs.id, { onDelete: "cascade" }),
    format: text("format").notNull().default("csv"),
    /** JSONata over the destination record shape `{record, workspace}` → one row object. */
    mapping: text("mapping").notNull(),
    /** Optional JSONata condition; records where it isn't true are left out. */
    filter: text("filter"),
    /** CSV column order; default: keys in order of first appearance. */
    columns: jsonb("columns").$type<string[]>(),
    ...timestamps(),
  },
  (t) => [index("exporters_ws_idx").on(t.workspaceId)],
);

/** Whole-workspace exports (backup, Obsidian-readable). Files live in `EXPORT_DIR`. */
export const workspaceExports = pgTable(
  "workspace_exports",
  {
    id: id(),
    workspaceId: workspaceId(),
    /** queued → running → done | failed. */
    status: text("status").notNull().default("queued"),
    /** `manual` or `scheduled`. */
    trigger: text("trigger").notNull().default("manual"),
    filename: text("filename"),
    bytes: integer("bytes"),
    counts: jsonb("counts").$type<Record<string, number>>().notNull().default({}),
    error: text("error"),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [index("workspace_exports_ws_idx").on(t.workspaceId)],
);

/**
 * Enrichers (ADR 0024): fill a type's fields from an external lookup. Defined as data: an
 * HTTP search/lookup config or a ScrapeLoom definition, plus a JSONata mapping to fields.
 */
export const enrichers = pgTable(
  "enrichers",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text("name").notNull(),
    /** Key for external refs and accounts, e.g. the service's name. */
    provider: text("provider").notNull(),
    /** `http` or `scrapeloom`. */
    kind: text("kind").notNull(),
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    typeId: uuid("type_id")
      .notNull()
      .references(() => typeDefs.id, { onDelete: "cascade" }),
    /** externalRef field that stores the picked id; enables refresh without a search. */
    refField: text("ref_field"),
    /** JSONata over `{record}` → search text. */
    query: text("query"),
    /** JSONata over `{payload, candidate, record}` → field values by key. */
    mapping: text("mapping").notNull(),
    accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
    /** Replace fields that already have values (default: only fill empty ones). */
    overwrite: boolean("overwrite").notNull().default(false),
    /** Run on capture (ADR 0027): `off`, `single` (only an unambiguous match), `first`. */
    auto: text("auto").notNull().default("off"),
    ...timestamps(),
  },
  (t) => [index("enrichers_ws_type_idx").on(t.workspaceId, t.typeId)],
);

/** Dashboard tiles (ADR 0025): a query plus a template, rendered on read. */
export const dashboardTiles = pgTable(
  "dashboard_tiles",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text("name").notNull(),
    /** `records` | `count` | `inbox`. */
    kind: text("kind").notNull(),
    /** `{typeId, filter, sort, limit, template, days}`; see the contract. */
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    position: integer("position").notNull().default(0),
    ...timestamps(),
  },
  (t) => [index("dashboard_tiles_ws_idx").on(t.workspaceId, t.position)],
);

/** Digests (ADR 0028): dashboard tiles rendered on a schedule and sent to a destination. */
export const digests = pgTable(
  "digests",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text("name").notNull(),
    destinationId: uuid("destination_id")
      .notNull()
      .references(() => destinations.id, { onDelete: "cascade" }),
    /** Tile ids in order; empty = every tile on the dashboard. */
    tileIds: jsonb("tile_ids").$type<string[]>().notNull().default([]),
    /** `daily` | `weekly`. */
    schedule: text("schedule").notNull().default("daily"),
    /** Local hour (0–23) in `time_zone`. */
    hour: integer("hour").notNull().default(8),
    /** Weekly: 0 = Sunday … 6 = Saturday. */
    weekday: integer("weekday").notNull().default(1),
    timeZone: text("time_zone").notNull().default("UTC"),
    /** Don't send when every tile is empty. */
    skipEmpty: boolean("skip_empty").notNull().default(true),
    enabled: boolean("enabled").notNull().default(true),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    lastRunId: uuid("last_run_id"),
    ...timestamps(),
  },
  (t) => [index("digests_ws_idx").on(t.workspaceId)],
);

/**
 * Tokens for the local bridge (ADR 0032): a process on the owner's machine that drives a browser
 * for the hub. Each token is bound to one workspace; only a SHA-256 of it is stored.
 */
export const bridgeTokens = pgTable(
  "bridge_tokens",
  {
    id: id(),
    workspaceId: workspaceId(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(),
    tokenHash: text("token_hash").notNull(),
    /** What the bridge said about itself when it last connected: version, browser, platform. */
    lastHello: jsonb("last_hello").$type<Record<string, unknown>>(),
    lastConnectedAt: timestamp("last_connected_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [uniqueIndex("bridge_tokens_hash_uq").on(t.tokenHash)],
);

/**
 * Versions of a site connector's sign-in definition (ADR 0033). `draft` → `tested` (a sign-in
 * with it succeeded) → `active` (the one sign-ins use; at most one per site) → `retired`.
 */
export const siteAuthVersions = pgTable(
  "site_auth_versions",
  {
    id: id(),
    workspaceId: workspaceId(),
    connectorId: uuid("connector_id")
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    status: text("status").notNull().default("draft"),
    /** The `AuthDefinition` (see `@scrapbook/sites`). */
    definition: jsonb("definition").$type<Record<string, unknown>>().notNull(),
    /** `manual` | `detected` | `ai` | `import`. */
    source: text("source").notNull().default("manual"),
    note: text("note"),
    aiCallId: uuid("ai_call_id").references(() => aiCalls.id, { onDelete: "set null" }),
    testedAt: timestamp("tested_at", { withTimezone: true }),
    testRunId: uuid("test_run_id"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("site_auth_versions_connector_version_uq").on(t.connectorId, t.version),
    uniqueIndex("site_auth_versions_active_uq")
      .on(t.connectorId)
      .where(sql`${t.status} = 'active'`),
  ],
);

/**
 * A login account's signed-in state (ADR 0033): the browser storage state, sealed like
 * credentials. One per account; kept separate from the account's password.
 */
/**
 * Site capabilities (ADR 0035): versioned operations on a site, one row per version of a key.
 * draft → tested → active → retired; at most one active version per (site, key). Active
 * capabilities are the site connector's actions (`site:<provider>:<key>`).
 */
export const siteCapabilityVersions = pgTable(
  "site_capability_versions",
  {
    id: id(),
    workspaceId: workspaceId(),
    connectorId: uuid("connector_id")
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    version: integer("version").notNull(),
    status: text("status").notNull().default("draft"),
    /** The `CapabilityDefinition` (see `@scrapbook/sites/capability`), fixtures included. */
    definition: jsonb("definition").$type<Record<string, unknown>>().notNull(),
    /** `manual` | `detected` | `ai` | `import`. */
    source: text("source").notNull().default("manual"),
    note: text("note"),
    aiCallId: uuid("ai_call_id").references(() => aiCalls.id, { onDelete: "set null" }),
    testedAt: timestamp("tested_at", { withTimezone: true }),
    testRunId: uuid("test_run_id"),
    /** `ok` | `degraded` (drift: the output stopped matching, or a status that worked fails). */
    health: text("health").notNull().default("ok"),
    healthError: text("health_error"),
    /** The failing response's shape (no values), for the person and the AI repair. */
    healthShape: jsonb("health_shape").$type<unknown>(),
    healthAt: timestamp("health_at", { withTimezone: true }),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    lastOkAt: timestamp("last_ok_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("site_capability_versions_key_version_uq").on(t.connectorId, t.key, t.version),
    uniqueIndex("site_capability_versions_active_uq")
      .on(t.connectorId, t.key)
      .where(sql`${t.status} = 'active'`),
  ],
);

export const siteSessions = pgTable(
  "site_sessions",
  {
    id: id(),
    workspaceId: workspaceId(),
    connectorId: uuid("connector_id")
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    /** `authenticated` | `expired` | `error` (signed in, but the check didn't pass). */
    status: text("status").notNull(),
    /** AES-256-GCM ciphertext of `{storageState, userAgent}`. Never returned by the API. */
    state: text("state").notNull(),
    authVersionId: uuid("auth_version_id").references(() => siteAuthVersions.id, {
      onDelete: "set null",
    }),
    authenticatedAt: timestamp("authenticated_at", { withTimezone: true }).notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    /** Why the last check failed or was inconclusive. */
    checkError: text("check_error"),
    /** The check's cookie expiry, when the definition names one. A hint, not the truth. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [uniqueIndex("site_sessions_account_uq").on(t.accountId)],
);

/** Inspections, sign-ins and checks against a site (ADR 0033): the discovery and session log. */
export const siteRuns = pgTable(
  "site_runs",
  {
    id: id(),
    workspaceId: workspaceId(),
    connectorId: uuid("connector_id")
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
    authVersionId: uuid("auth_version_id").references(() => siteAuthVersions.id, {
      onDelete: "set null",
    }),
    /** `inspect` | `login` | `record` (a task, for capabilities) | `test` (a capability). */
    kind: text("kind").notNull(),
    /** `test` runs: the capability version tested. */
    capabilityVersionId: uuid("capability_version_id").references(() => siteCapabilityVersions.id, {
      onDelete: "set null",
    }),
    /** Sign-ins: `auto` (run the steps) or `manual` (the person signs in). */
    mode: text("mode"),
    /** queued → running → waiting (for the person) → succeeded | failed | cancelled. */
    status: text("status").notNull().default("queued"),
    /** What the person is asked to do while `waiting`. */
    waitingFor: text("waiting_for"),
    /** Set by the UI: `confirm` (I'm signed in) or `cancel`. */
    control: text("control"),
    /** `[{at, level, message}]`, without secrets. */
    log: jsonb("log").$type<unknown[]>().notNull().default([]),
    /** Snapshots outlines, detection notes, check results. */
    observations: jsonb("observations").$type<Record<string, unknown>>().notNull().default({}),
    /** The latest screenshot (data URL), for watching a run. */
    screenshot: text("screenshot"),
    url: text("url"),
    error: text("error"),
    jobId: text("job_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("site_runs_ws_connector_idx").on(t.workspaceId, t.connectorId, t.createdAt)],
);
