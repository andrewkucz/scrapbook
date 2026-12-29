/**
 * Phase 2 procedures: connectors (ADR 0009), accounts with encrypted credentials, destinations
 * (action + account + JSONata mapping) and their runs (the job log).
 */
import { oc } from "@orpc/contract";
import { keySchema } from "@scrapbook/fields/defs";
import { z } from "zod";

import { weaverSessionSchema, weaverSessionStartedSchema } from "./weaver";

const jsonSchema = z.record(z.string(), z.unknown());

// ---------- Connectors ----------

export const securitySchemeSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  credential: z
    .discriminatedUnion("type", [
      z.object({ type: z.literal("apiKey"), in: z.enum(["header", "query"]), name: z.string() }),
      z.object({ type: z.literal("bearer") }),
      z.object({ type: z.literal("basic") }),
      z.object({
        type: z.literal("oauth2"),
        authorizationUrl: z.string().optional(),
        tokenUrl: z.string().optional(),
        scopes: z.array(z.string()),
      }),
    ])
    .nullable(),
});
export type SecurityScheme = z.infer<typeof securitySchemeSchema>;

export const connectorHealthSchema = z.object({
  /** ok: recent runs succeed; degraded: some recent failures; failing: last run failed; idle: no runs. */
  status: z.enum(["ok", "degraded", "failing", "idle"]),
  /** Counts over the last 7 days. */
  succeeded: z.number().int(),
  failed: z.number().int(),
  pending: z.number().int(),
  lastSuccessAt: z.iso.datetime().nullable(),
  lastFailureAt: z.iso.datetime().nullable(),
  lastError: z.string().nullable(),
  avgDurationMs: z.number().nullable(),
});
export type ConnectorHealth = z.infer<typeof connectorHealthSchema>;

export const connectorSchema = z.object({
  id: z.uuid(),
  provider: z.string(),
  /** `openapi`: actions from a spec. `webhook`: one action that POSTs JSON to `webhookUrl`. */
  kind: z.enum(["openapi", "webhook"]),
  name: z.string(),
  webhookUrl: z.string().nullable(),
  specUrl: z.string().nullable(),
  /** Overrides the spec's server URL. */
  baseUrl: z.string().nullable(),
  /** The URL actions are sent to (base URL or the spec's first server). */
  effectiveBaseUrl: z.string().nullable(),
  specTitle: z.string().nullable(),
  specVersion: z.string().nullable(),
  specLoadedAt: z.iso.datetime().nullable(),
  specError: z.string().nullable(),
  actionCount: z.number().int(),
  securitySchemes: z.array(securitySchemeSchema),
  accountCount: z.number().int(),
  destinationCount: z.number().int(),
  health: connectorHealthSchema,
  updatedAt: z.iso.datetime(),
});
export type Connector = z.infer<typeof connectorSchema>;

export const actionSchema = z.object({
  id: z.string(),
  kind: z.string(),
  provider: z.string(),
  title: z.string(),
  description: z.string().optional(),
  effect: z.enum(["read", "write", "destructive"]),
  idempotent: z.boolean().optional(),
  http: z.object({ method: z.string(), path: z.string() }).optional(),
  tags: z.array(z.string()).optional(),
  input: jsonSchema,
  output: jsonSchema.optional(),
});
export type Action = z.infer<typeof actionSchema>;

const connectorInput = z.object({
  name: z.string().min(1).max(100),
  /** Defaults to `openapi`. */
  kind: z.enum(["openapi", "webhook"]).optional(),
  /** Webhook connectors: where to POST. */
  webhookUrl: z.url().nullish(),
  /** Where to load the spec from. Either this or `spec` is required on create. */
  specUrl: z.url().nullish(),
  /** A pasted spec (JSON). Takes precedence over `specUrl`. */
  spec: jsonSchema.nullish(),
  baseUrl: z.url().nullish(),
});

const connectors = {
  list: oc
    .route({ method: "GET", path: "/connectors", tags: ["connectors"], summary: "List connectors" })
    .output(z.array(connectorSchema)),
  get: oc
    .route({
      method: "GET",
      path: "/connectors/{id}",
      tags: ["connectors"],
      summary: "Get a connector",
    })
    .input(z.object({ id: z.uuid() }))
    .output(connectorSchema),
  /**
   * OpenAPI: loads and checks the spec right away; fails with 400 if it can't be used.
   * Webhook: needs `webhookUrl`; sign requests with an `hmac` account.
   */
  create: oc
    .route({
      method: "POST",
      path: "/connectors",
      tags: ["connectors"],
      summary: "Add a connector (OpenAPI or webhook)",
    })
    .input(connectorInput.extend({ provider: keySchema.optional() }))
    .output(connectorSchema),
  update: oc
    .route({
      method: "PATCH",
      path: "/connectors/{id}",
      tags: ["connectors"],
      summary: "Edit a connector",
    })
    .input(connectorInput.partial().extend({ id: z.uuid() }))
    .output(connectorSchema),
  /** Re-fetches the spec from `specUrl`. On failure the cached spec is kept and `specError` set. */
  reload: oc
    .route({
      method: "POST",
      path: "/connectors/{id}/reload",
      tags: ["connectors"],
      summary: "Reload a connector's spec",
    })
    .input(z.object({ id: z.uuid() }))
    .output(connectorSchema),
  delete: oc
    .route({
      method: "DELETE",
      path: "/connectors/{id}",
      tags: ["connectors"],
      summary: "Delete a connector",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  actions: oc
    .route({
      method: "GET",
      path: "/connectors/{id}/actions",
      tags: ["connectors"],
      summary: "List a connector's actions",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.array(actionSchema)),
};

// ---------- Accounts ----------

export const credentialInputSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("apiKey"),
    in: z.enum(["header", "query"]),
    name: z.string().min(1).max(200),
    value: z.string().min(1).max(4000),
  }),
  z.object({ type: z.literal("bearer"), token: z.string().min(1).max(8000) }),
  /** Webhooks: signs each body as `x-scrapbook-signature: sha256=HMAC(secret, "<ts>.<body>")`. */
  z.object({ type: z.literal("hmac"), secret: z.string().min(16).max(4000) }),
  z.object({
    type: z.literal("basic"),
    username: z.string().min(1).max(500),
    password: z.string().max(4000),
  }),
]);
export type CredentialInput = z.infer<typeof credentialInputSchema>;

/**
 * Accounts never expose their secrets; `hint` shows enough to tell them apart.
 *
 * - `weaver`: a Scrape Weaver connection (ADR 0038, 0039): a website login or an OAuth account
 *   the person shared with this workspace on Weaver's page. The hub stores only its id; Weaver
 *   holds the password, session or tokens.
 * - `removed`: Weaver doesn't share that connection with the workspace any more (it was
 *   removed there, or unshared). Connect it again (`accounts.connect`) to bring it back.
 * - `retired`: stored before websites and OAuth moved to Scrape Weaver; it can't be used. Delete
 *   it and connect the account again.
 */
export const accountSchema = z.object({
  id: z.uuid(),
  provider: z.string(),
  label: z.string(),
  credentialType: z.enum(["apiKey", "bearer", "basic", "hmac", "weaver", "removed", "retired"]),
  /** `weaver` and `removed` accounts: the connection in Scrape Weaver. */
  connection: z.object({ id: z.string(), kind: z.enum(["site", "oauth"]) }).nullable(),
  hint: z.string(),
  scopes: z.array(z.string()),
  expiresAt: z.iso.datetime().nullable(),
  destinationCount: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Account = z.infer<typeof accountSchema>;

const accounts = {
  list: oc
    .route({ method: "GET", path: "/accounts", tags: ["accounts"], summary: "List accounts" })
    .input(z.object({ provider: z.string().optional() }))
    .output(z.array(accountSchema)),
  create: oc
    .route({ method: "POST", path: "/accounts", tags: ["accounts"], summary: "Add an account" })
    .input(
      z.object({
        provider: z.string().min(1).max(100),
        label: z.string().min(1).max(100),
        credential: credentialInputSchema,
      }),
    )
    .output(accountSchema),
  /** Omit `credential` to keep the stored one. */
  update: oc
    .route({
      method: "PATCH",
      path: "/accounts/{id}",
      tags: ["accounts"],
      summary: "Edit an account",
    })
    .input(
      z.object({
        id: z.uuid(),
        label: z.string().min(1).max(100).optional(),
        credential: credentialInputSchema.optional(),
      }),
    )
    .output(accountSchema),
  /**
   * Connects accounts through Scrape Weaver (ADR 0039): starts a connect session and returns
   * Weaver's page to send the person to, with a code shown on both sides. The person connects,
   * picks or signs in the accounts there (passwords and OAuth client secrets are typed into
   * Weaver only); poll `accounts.connectStatus` until it settles.
   *
   * - `oauth`: OAuth accounts for a connector. Weaver's new-app form is prefilled from its spec.
   * - `site`: another login for a linked website.
   * - `newSite`: a website to link (and its logins), prefilled from `name` and `startUrl`.
   * - `repair`: sign a website login in again, or authorize an OAuth account again. A `removed`
   *   account connects again instead.
   */
  connect: oc
    .route({
      method: "POST",
      path: "/accounts/connect",
      tags: ["accounts"],
      summary: "Connect accounts through Scrape Weaver",
    })
    .input(
      z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("oauth"),
          connectorId: z.uuid(),
          /** The new account's name in Weaver. */
          label: z.string().min(1).max(100).optional(),
        }),
        z.object({ kind: z.literal("site"), siteId: z.uuid() }),
        z.object({
          kind: z.literal("newSite"),
          name: z.string().min(1).max(100).optional(),
          startUrl: z.url().optional(),
        }),
        z.object({ kind: z.literal("repair"), accountId: z.uuid() }),
      ]),
    )
    .output(weaverSessionStartedSchema),
  /**
   * The connect session, after waiting up to 15 s for a change. Once it completes, the
   * connections the person shared are linked as accounts in this workspace (linking again does
   * nothing) and listed in `accounts`.
   */
  connectStatus: oc
    .route({
      method: "GET",
      path: "/accounts/connect/{sessionId}",
      tags: ["accounts"],
      summary: "Wait for a Scrape Weaver connect session",
    })
    .input(z.object({ sessionId: z.uuid() }))
    .output(weaverSessionSchema),
  /** Fails with 409 while a destination uses the account. */
  delete: oc
    .route({
      method: "DELETE",
      path: "/accounts/{id}",
      tags: ["accounts"],
      summary: "Delete an account",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
};

// ---------- Destinations ----------

export const destinationSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  actionId: z.string(),
  /** Null when the action's connector is gone. */
  action: actionSchema.omit({ input: true, output: true }).nullable(),
  provider: z.string(),
  accountId: z.uuid().nullable(),
  accountLabel: z.string().nullable(),
  mapping: z.string(),
  resultMap: z.string().nullable(),
  typeId: z.uuid().nullable(),
  requireApproval: z.boolean(),
  lastRun: z.object({ id: z.uuid(), status: z.string(), createdAt: z.iso.datetime() }).nullable(),
  updatedAt: z.iso.datetime(),
});
export type Destination = z.infer<typeof destinationSchema>;

const destinationInput = z.object({
  name: z.string().min(1).max(100),
  actionId: z.string().min(1),
  accountId: z.uuid().nullish(),
  /** JSONata over `{url, record, workspace}`; must produce the action's input. */
  mapping: z.string().min(1).max(20_000),
  /** JSONata over `{output, input, record, url}` → `{id, url}`. Default: `output.id`. */
  resultMap: z.string().max(5_000).nullish(),
  typeId: z.uuid().nullish(),
  requireApproval: z.boolean().optional(),
});

/** What a send is about: a record (its first URL field fills `url`) or a bare URL. */
const sendTarget = z.object({
  recordId: z.uuid().nullish(),
  url: z.url().nullish(),
});

export const mappingPreviewSchema = z.object({
  /** The JSONata input. */
  context: z.unknown(),
  input: z.unknown().nullable(),
  /** Mapping errors, then action input validation issues. */
  issues: z.array(z.object({ path: z.string(), message: z.string() })),
  ok: z.boolean(),
});

const destinations = {
  list: oc
    .route({
      method: "GET",
      path: "/destinations",
      tags: ["destinations"],
      summary: "List destinations",
    })
    .input(z.object({ typeId: z.uuid().optional() }))
    .output(z.array(destinationSchema)),
  get: oc
    .route({
      method: "GET",
      path: "/destinations/{id}",
      tags: ["destinations"],
      summary: "Get a destination",
    })
    .input(z.object({ id: z.uuid() }))
    .output(destinationSchema),
  create: oc
    .route({
      method: "POST",
      path: "/destinations",
      tags: ["destinations"],
      summary: "Add a destination",
    })
    .input(destinationInput)
    .output(destinationSchema),
  update: oc
    .route({
      method: "PUT",
      path: "/destinations/{id}",
      tags: ["destinations"],
      summary: "Edit a destination",
    })
    .input(destinationInput.extend({ id: z.uuid() }))
    .output(destinationSchema),
  delete: oc
    .route({
      method: "DELETE",
      path: "/destinations/{id}",
      tags: ["destinations"],
      summary: "Delete a destination",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  /** A starting mapping for an action, from its input schema. */
  suggestMapping: oc
    .route({
      method: "GET",
      path: "/destinations/suggest-mapping",
      tags: ["destinations"],
      summary: "Suggest a mapping for an action",
    })
    .input(z.object({ actionId: z.string() }))
    .output(z.object({ mapping: z.string() })),
  /** Dry run: evaluates a mapping (saved or draft) against a record or URL. Calls nothing. */
  preview: oc
    .route({
      method: "POST",
      path: "/destinations/preview",
      tags: ["destinations"],
      summary: "Preview a mapping",
    })
    .input(sendTarget.extend({ actionId: z.string(), mapping: z.string() }))
    .output(mappingPreviewSchema),
  /**
   * "Copy as curl": the exact request a send would make for this record or URL, with the
   * account's secret replaced by shell variables (`$API_KEY`, `$TOKEN`, …).
   */
  curl: oc
    .route({
      method: "POST",
      path: "/destinations/{id}/curl",
      tags: ["destinations"],
      summary: "Render a send as curl",
    })
    .input(sendTarget.extend({ id: z.uuid() }))
    .output(
      z.object({
        curl: z.string().nullable(),
        request: z
          .object({
            method: z.string(),
            url: z.string(),
            headers: z.record(z.string(), z.string()),
            body: z.string().nullable(),
          })
          .nullable(),
        /** Why there's no request (mapping errors, input that doesn't fit the action). */
        issues: z.array(z.object({ path: z.string(), message: z.string() })),
      }),
    ),
  /** Queues a run (a pg-boss job). Poll `runs.get` for the result. */
  send: oc
    .route({
      method: "POST",
      path: "/destinations/{id}/send",
      tags: ["destinations"],
      summary: "Send a record or URL to a destination",
    })
    .input(sendTarget.extend({ id: z.uuid() }))
    .output(z.lazy(() => runSchema)),
};

// ---------- Runs (job log) ----------

export const runStatusSchema = z.enum(["queued", "running", "retrying", "succeeded", "failed"]);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const runSchema = z.object({
  id: z.uuid(),
  destinationId: z.uuid().nullable(),
  destinationName: z.string().nullable(),
  actionId: z.string(),
  provider: z.string(),
  accountId: z.uuid().nullable(),
  recordId: z.uuid().nullable(),
  recordTitle: z.string().nullable(),
  trigger: z.object({
    kind: z.enum(["record", "url", "digest"]),
    url: z.string().nullish(),
    /** What started it besides a person: an inbox decision, an automation trigger or a digest. */
    via: z
      .object({
        kind: z.enum(["inbox", "trigger", "digest"]),
        id: z.uuid(),
        name: z.string().nullable(),
      })
      .nullish(),
  }),
  status: runStatusSchema,
  attempts: z.number().int(),
  maxAttempts: z.number().int(),
  input: z.unknown().nullable(),
  output: z.unknown().nullable(),
  error: z.string().nullable(),
  httpStatus: z.number().int().nullable(),
  /** The item the action created, e.g. the imported item in the destination app. */
  ref: z.object({ id: z.string(), url: z.string().nullable() }).nullable(),
  log: z.array(z.object({ at: z.iso.datetime(), attempt: z.number().int(), message: z.string() })),
  jobId: z.string().nullable(),
  createdAt: z.iso.datetime(),
  startedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
  durationMs: z.number().int().nullable(),
});
export type Run = z.infer<typeof runSchema>;

const runs = {
  list: oc
    .route({ method: "GET", path: "/runs", tags: ["runs"], summary: "List runs (the job log)" })
    .input(
      z.object({
        destinationId: z.uuid().optional(),
        recordId: z.uuid().optional(),
        provider: z.string().optional(),
        status: runStatusSchema.optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      }),
    )
    .output(z.object({ items: z.array(runSchema), total: z.number().int() })),
  get: oc
    .route({ method: "GET", path: "/runs/{id}", tags: ["runs"], summary: "Get a run" })
    .input(z.object({ id: z.uuid() }))
    .output(runSchema),
  /** Re-queues a failed run with a fresh set of attempts. */
  retry: oc
    .route({
      method: "POST",
      path: "/runs/{id}/retry",
      tags: ["runs"],
      summary: "Retry a failed run",
    })
    .input(z.object({ id: z.uuid() }))
    .output(runSchema),
};

export const integrations = { connectors, accounts, destinations, runs };
