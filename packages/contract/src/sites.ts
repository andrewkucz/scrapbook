/**
 * Sites and the bridge (ADR 0032, 0033). A site is a connector of kind `site`: a set of domains
 * with a versioned sign-in definition. Login accounts sign in through the local bridge, and
 * their sessions (sealed browser state) then authenticate HTTP requests to the site anywhere an
 * account can be used: API importers, enrichers, destinations.
 */
import { oc } from "@orpc/contract";
import { keySchema } from "@scrapbook/fields/defs";
import { z } from "zod";

import { accountSchema } from "./integrations";

// ---------- Bridge ----------

const helloSchema = z.object({
  /** Bridge protocol; 1 can sign in, 2 also records tasks and runs browser capabilities. */
  protocol: z.number().int().nullable().optional(),
  version: z.string(),
  browser: z.string(),
  platform: z.string(),
  headless: z.boolean(),
});

export const bridgeTokenSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** The token's first characters, e.g. `sbb_AbC1`. */
  prefix: z.string(),
  lastConnectedAt: z.iso.datetime().nullable(),
  lastHello: helloSchema.nullable(),
  createdAt: z.iso.datetime(),
});
export type BridgeToken = z.infer<typeof bridgeTokenSchema>;

export const bridgeStatusSchema = z.object({
  connected: z.boolean(),
  tokenId: z.uuid().nullable(),
  tokenName: z.string().nullable(),
  connectedAt: z.iso.datetime().nullable(),
  hello: helloSchema.nullable(),
  /** Browser sessions open right now. */
  sessions: z.array(z.object({ session: z.string(), url: z.string(), title: z.string() })),
});
export type BridgeStatus = z.infer<typeof bridgeStatusSchema>;

export const bridgeTrySchema = z.object({
  url: z.string(),
  title: z.string(),
  status: z.number().int().nullable(),
  /** A JPEG data URL. */
  screenshot: z.string(),
  /** The value-free page outline the AI proposer would see. */
  outline: z.string(),
  loginEntry: z.string().nullable(),
  loginForm: z.enum(["password", "identifier"]).nullable(),
  challenge: z.string().nullable(),
  requests: z.number().int(),
});
export type BridgeTry = z.infer<typeof bridgeTrySchema>;

const bridge = {
  status: oc
    .route({ method: "GET", path: "/bridge/status", tags: ["bridge"], summary: "Bridge status" })
    .input(z.object({}))
    .output(bridgeStatusSchema),
  tokens: oc
    .route({
      method: "GET",
      path: "/bridge/tokens",
      tags: ["bridge"],
      summary: "List bridge tokens",
    })
    .input(z.object({}))
    .output(z.array(bridgeTokenSchema)),
  /** The token is returned once; the bridge connects with it to this workspace only. */
  createToken: oc
    .route({
      method: "POST",
      path: "/bridge/tokens",
      tags: ["bridge"],
      summary: "Create a bridge token",
    })
    .input(z.object({ name: z.string().min(1).max(100) }))
    .output(z.object({ token: z.string(), item: bridgeTokenSchema })),
  /** Revokes the token and disconnects its bridge. */
  deleteToken: oc
    .route({
      method: "DELETE",
      path: "/bridge/tokens/{id}",
      tags: ["bridge"],
      summary: "Revoke a bridge token",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  /** Opens a page in the bridge's browser, inspects it and closes it: proves the bridge works. */
  try: oc
    .route({
      method: "POST",
      path: "/bridge/try",
      tags: ["bridge"],
      summary: "Inspect a page through the bridge",
    })
    .input(z.object({ url: z.url() }))
    .output(bridgeTrySchema),
};

// ---------- Sites ----------

const issueSchema = z.object({ path: z.string(), message: z.string() });

export const siteAuthVersionSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
  status: z.enum(["draft", "tested", "active", "retired"]),
  source: z.enum(["manual", "detected", "ai", "import"]),
  /** The `AuthDefinition` (`@scrapbook/sites`). */
  definition: z.record(z.string(), z.unknown()),
  note: z.string().nullable(),
  aiCallId: z.uuid().nullable(),
  testedAt: z.iso.datetime().nullable(),
  testRunId: z.uuid().nullable(),
  /** Problems with the definition (schema or domains). A version with issues can't run. */
  issues: z.array(issueSchema),
  createdAt: z.iso.datetime(),
});
export type SiteAuthVersion = z.infer<typeof siteAuthVersionSchema>;

export const siteSessionSchema = z.object({
  status: z.enum(["authenticated", "expired", "error"]),
  authenticatedAt: z.iso.datetime(),
  checkedAt: z.iso.datetime().nullable(),
  checkError: z.string().nullable(),
  expiresAt: z.iso.datetime().nullable(),
  authVersion: z.number().int().nullable(),
  cookieCount: z.number().int(),
});
export type SiteSession = z.infer<typeof siteSessionSchema>;

export const siteAccountSchema = z.object({
  account: accountSchema,
  session: siteSessionSchema.nullable(),
  /** A sign-in run that's still going. */
  activeRunId: z.uuid().nullable(),
});
export type SiteAccount = z.infer<typeof siteAccountSchema>;

export const siteRunSummarySchema = z.object({
  id: z.uuid(),
  /** `record`: the person does a task once and capabilities are drafted from it. `test`: a capability's test run. */
  kind: z.enum(["inspect", "login", "record", "test"]),
  mode: z.enum(["auto", "manual"]).nullable(),
  status: z.enum(["queued", "running", "waiting", "succeeded", "failed", "cancelled"]),
  waitingFor: z.string().nullable(),
  accountId: z.uuid().nullable(),
  accountLabel: z.string().nullable(),
  authVersion: z.number().int().nullable(),
  error: z.string().nullable(),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
});
export type SiteRunSummary = z.infer<typeof siteRunSummarySchema>;

export const siteRunSchema = siteRunSummarySchema.extend({
  connectorId: z.uuid(),
  authVersionId: z.uuid().nullable(),
  capabilityVersionId: z.uuid().nullable(),
  log: z.array(
    z.object({ at: z.string(), level: z.enum(["info", "warn", "error"]), message: z.string() }),
  ),
  observations: z.record(z.string(), z.unknown()),
  /** The latest screenshot (JPEG data URL). */
  screenshot: z.string().nullable(),
  url: z.string().nullable(),
  startedAt: z.iso.datetime().nullable(),
});
export type SiteRun = z.infer<typeof siteRunSchema>;

export const siteSchema = z.object({
  /** The site's connector id. */
  id: z.uuid(),
  /** Accounts for the site use this provider key. */
  provider: z.string(),
  name: z.string(),
  startUrl: z.string(),
  domains: z.array(z.string()),
  activeVersion: z.object({ id: z.uuid(), version: z.number().int() }).nullable(),
  versionCount: z.number().int(),
  accountCount: z.number().int(),
  sessions: z.object({
    authenticated: z.number().int(),
    expired: z.number().int(),
    error: z.number().int(),
  }),
  lastRun: siteRunSummarySchema.nullable(),
  /** Capabilities with an active version, and how many of those are degraded (drift). */
  capabilities: z.object({ active: z.number().int(), degraded: z.number().int() }),
  updatedAt: z.iso.datetime(),
});
export type Site = z.infer<typeof siteSchema>;

// ---------- Capabilities (ADR 0035) ----------

export const capabilityHealthSchema = z.enum(["ok", "degraded"]);

export const siteCapabilityVersionSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  version: z.number().int(),
  status: z.enum(["draft", "tested", "active", "retired"]),
  source: z.enum(["manual", "detected", "ai", "import"]),
  /** The `CapabilityDefinition` (`@scrapbook/sites/capability`), fixtures included. */
  definition: z.record(z.string(), z.unknown()),
  note: z.string().nullable(),
  aiCallId: z.uuid().nullable(),
  testedAt: z.iso.datetime().nullable(),
  testRunId: z.uuid().nullable(),
  health: capabilityHealthSchema,
  /** Why it's degraded: the output stopped matching its schema, or a status that worked fails. */
  healthError: z.string().nullable(),
  /** The failing response's shape (types only). */
  healthShape: z.unknown().nullable(),
  healthAt: z.iso.datetime().nullable(),
  lastRunAt: z.iso.datetime().nullable(),
  lastOkAt: z.iso.datetime().nullable(),
  /** Problems (schema, domains, fixtures that no longer replay). A version with issues can't run. */
  issues: z.array(issueSchema),
  createdAt: z.iso.datetime(),
});
export type SiteCapabilityVersion = z.infer<typeof siteCapabilityVersionSchema>;

/** One key of a site, with its versions (newest first). */
export const siteCapabilitySchema = z.object({
  key: z.string(),
  /** `site:<provider>:<key>`: how destinations, importers and agents refer to it. */
  actionId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  effect: z.enum(["read", "write", "destructive"]),
  kind: z.enum(["http", "browser"]),
  active: siteCapabilityVersionSchema.nullable(),
  versions: z.array(siteCapabilityVersionSchema),
});
export type SiteCapability = z.infer<typeof siteCapabilitySchema>;

/** A candidate found in a recorded task, and the draft saved for it. */
export const recordedCandidateSchema = z.object({
  label: z.string(),
  kind: z.enum(["json", "graphql", "form"]),
  key: z.string(),
  version: z.number().int().nullable(),
  effect: z.enum(["read", "write", "destructive"]),
  error: z.string().nullable(),
});

const domainList = z.array(z.string().min(1).max(253)).min(1).max(10);

const sites = {
  list: oc
    .route({ method: "GET", path: "/sites", tags: ["sites"], summary: "List sites" })
    .input(z.object({}))
    .output(z.array(siteSchema)),
  get: oc
    .route({ method: "GET", path: "/sites/{id}", tags: ["sites"], summary: "Get a site" })
    .input(z.object({ id: z.uuid() }))
    .output(siteSchema),
  /**
   * Adds a site. `domains` defaults to the start URL's host. Pass `definition` to start from a
   * sign-in definition exported elsewhere; it becomes a draft to test.
   */
  create: oc
    .route({ method: "POST", path: "/sites", tags: ["sites"], summary: "Add a site" })
    .input(
      z.object({
        name: z.string().min(1).max(100),
        startUrl: z.url(),
        domains: domainList.optional(),
        provider: keySchema.optional(),
        definition: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .output(siteSchema),
  update: oc
    .route({ method: "PATCH", path: "/sites/{id}", tags: ["sites"], summary: "Edit a site" })
    .input(
      z.object({
        id: z.uuid(),
        name: z.string().min(1).max(100).optional(),
        startUrl: z.url().optional(),
        domains: domainList.optional(),
      }),
    )
    .output(siteSchema),
  /** Deletes the site with its versions, sessions and runs. Its accounts stay. */
  delete: oc
    .route({ method: "DELETE", path: "/sites/{id}", tags: ["sites"], summary: "Delete a site" })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  versions: oc
    .route({
      method: "GET",
      path: "/sites/{id}/versions",
      tags: ["sites"],
      summary: "List a site's sign-in definitions",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.array(siteAuthVersionSchema)),
  /** Saves a definition as a new draft. Invalid definitions are refused with their issues. */
  saveVersion: oc
    .route({
      method: "POST",
      path: "/sites/{id}/versions",
      tags: ["sites"],
      summary: "Save a sign-in definition as a draft",
    })
    .input(
      z.object({
        id: z.uuid(),
        definition: z.record(z.string(), z.unknown()),
        note: z.string().max(500).nullish(),
      }),
    )
    .output(siteAuthVersionSchema),
  /**
   * Makes a version the one sign-ins use; the previous one is retired. Only versions a sign-in
   * succeeded with, unless `force`.
   */
  activateVersion: oc
    .route({
      method: "POST",
      path: "/sites/{id}/versions/{versionId}/activate",
      tags: ["sites"],
      summary: "Activate a sign-in definition",
    })
    .input(z.object({ id: z.uuid(), versionId: z.uuid(), force: z.boolean().optional() }))
    .output(siteAuthVersionSchema),
  /** Drafts only. */
  deleteVersion: oc
    .route({
      method: "DELETE",
      path: "/sites/{id}/versions/{versionId}",
      tags: ["sites"],
      summary: "Delete a draft definition",
    })
    .input(z.object({ id: z.uuid(), versionId: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  accounts: oc
    .route({
      method: "GET",
      path: "/sites/{id}/accounts",
      tags: ["sites"],
      summary: "A site's accounts and their sessions",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.array(siteAccountSchema)),
  /**
   * Opens the site in the bridge's browser, finds the way in and the sign-in form, and saves
   * draft definitions: one from detection, one from the AI proposer when it's configured.
   */
  inspect: oc
    .route({
      method: "POST",
      path: "/sites/{id}/inspect",
      tags: ["sites"],
      summary: "Inspect a site's sign-in",
    })
    .input(z.object({ id: z.uuid(), useAi: z.boolean().default(true) }))
    .output(siteRunSchema),
  /**
   * Asks the AI proposer for a draft. It sees value-free page outlines from the latest
   * inspection and, with `runId`, what happened in that sign-in; with `versionId`, it revises
   * that definition.
   */
  propose: oc
    .route({
      method: "POST",
      path: "/sites/{id}/propose",
      tags: ["sites"],
      summary: "Propose a definition with AI",
    })
    .input(z.object({ id: z.uuid(), runId: z.uuid().nullish(), versionId: z.uuid().nullish() }))
    .output(siteAuthVersionSchema),
  /**
   * Signs an account in through the bridge. `auto` runs the definition's steps and hands over
   * to the person when it's stuck; `manual` opens the sign-in page and waits for them.
   * `versionId` tests a draft; otherwise the active version is used.
   */
  signIn: oc
    .route({
      method: "POST",
      path: "/sites/{id}/sign-in",
      tags: ["sites"],
      summary: "Sign an account in",
    })
    .input(
      z.object({
        id: z.uuid(),
        accountId: z.uuid(),
        versionId: z.uuid().nullish(),
        mode: z.enum(["auto", "manual"]).default("auto"),
      }),
    )
    .output(siteRunSchema),
  /** Runs the active definition's check against the stored session and updates its status. */
  checkSession: oc
    .route({
      method: "POST",
      path: "/sites/{id}/accounts/{accountId}/check",
      tags: ["sites"],
      summary: "Check an account's session",
    })
    .input(z.object({ id: z.uuid(), accountId: z.uuid() }))
    .output(siteAccountSchema),
  forgetSession: oc
    .route({
      method: "DELETE",
      path: "/sites/{id}/accounts/{accountId}/session",
      tags: ["sites"],
      summary: "Forget an account's session",
    })
    .input(z.object({ id: z.uuid(), accountId: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  runs: oc
    .route({
      method: "GET",
      path: "/sites/{id}/runs",
      tags: ["sites"],
      summary: "A site's recent runs",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.array(siteRunSummarySchema)),
  run: oc
    .route({
      method: "GET",
      path: "/sites/runs/{runId}",
      tags: ["sites"],
      summary: "Get a site run",
    })
    .input(z.object({ runId: z.uuid() }))
    .output(siteRunSchema),
  capabilities: oc
    .route({
      method: "GET",
      path: "/sites/{id}/capabilities",
      tags: ["sites"],
      summary: "A site's capabilities and their versions",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.array(siteCapabilitySchema)),
  /**
   * Saves a capability definition as the next draft of its key. Invalid ones are refused with
   * their issues; recorded fixtures must still replay.
   */
  saveCapability: oc
    .route({
      method: "POST",
      path: "/sites/{id}/capabilities",
      tags: ["sites"],
      summary: "Save a capability as a draft",
    })
    .input(
      z.object({
        id: z.uuid(),
        definition: z.record(z.string(), z.unknown()),
        note: z.string().max(500).nullish(),
      }),
    )
    .output(siteCapabilityVersionSchema),
  /** Only tested versions, unless `force`; the key's previous active version is retired. */
  activateCapability: oc
    .route({
      method: "POST",
      path: "/sites/{id}/capabilities/versions/{versionId}/activate",
      tags: ["sites"],
      summary: "Activate a capability version",
    })
    .input(z.object({ id: z.uuid(), versionId: z.uuid(), force: z.boolean().optional() }))
    .output(siteCapabilityVersionSchema),
  /** Retires the active version: the action disappears until another version is activated. */
  retireCapability: oc
    .route({
      method: "POST",
      path: "/sites/{id}/capabilities/versions/{versionId}/retire",
      tags: ["sites"],
      summary: "Retire a capability version",
    })
    .input(z.object({ id: z.uuid(), versionId: z.uuid() }))
    .output(siteCapabilityVersionSchema),
  deleteCapability: oc
    .route({
      method: "DELETE",
      path: "/sites/{id}/capabilities/versions/{versionId}",
      tags: ["sites"],
      summary: "Delete a capability version (not the active one)",
    })
    .input(z.object({ id: z.uuid(), versionId: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  /**
   * Runs a version live with an account. A read that succeeds and fits its schema becomes
   * tested, and its redacted response a fixture. Writes run only with `confirm: true`: they
   * change real data.
   */
  testCapability: oc
    .route({
      method: "POST",
      path: "/sites/{id}/capabilities/versions/{versionId}/test",
      tags: ["sites"],
      summary: "Test a capability version",
    })
    .input(
      z.object({
        id: z.uuid(),
        versionId: z.uuid(),
        accountId: z.uuid().nullish(),
        input: z.record(z.string(), z.unknown()).default({}),
        confirm: z.boolean().optional(),
      }),
    )
    .output(siteRunSchema),
  /** "Copy as curl" for an `http` version, with session and prelude placeholders. */
  capabilityCurl: oc
    .route({
      method: "POST",
      path: "/sites/{id}/capabilities/versions/{versionId}/curl",
      tags: ["sites"],
      summary: "A capability's request as curl",
    })
    .input(
      z.object({
        id: z.uuid(),
        versionId: z.uuid(),
        input: z.record(z.string(), z.unknown()).default({}),
      }),
    )
    .output(z.object({ curl: z.string().nullable(), error: z.string().nullable() })),
  /**
   * Opens the site in the bridge, signed in as `accountId` when given, and records while the
   * person does a task once. Done (`controlRun` confirm) ends it; candidates are detected and
   * drafted, and the AI proposer drafts too when it's available.
   */
  record: oc
    .route({
      method: "POST",
      path: "/sites/{id}/record",
      tags: ["sites"],
      summary: "Record a task to draft capabilities",
    })
    .input(
      z.object({
        id: z.uuid(),
        accountId: z.uuid().nullish(),
        url: z.url().nullish(),
        useAi: z.boolean().default(true),
      }),
    )
    .output(siteRunSchema),
  /**
   * Asks the AI proposer for capability drafts: from a recorded task (`runId`), or, with
   * `versionId`, a repair of that version from its drift.
   */
  proposeCapability: oc
    .route({
      method: "POST",
      path: "/sites/{id}/capabilities/propose",
      tags: ["sites"],
      summary: "Draft or repair capabilities with AI",
    })
    .input(z.object({ id: z.uuid(), runId: z.uuid().nullish(), versionId: z.uuid().nullish() }))
    .output(z.array(siteCapabilityVersionSchema)),
  /** `confirm`: the person finished signing in. `cancel`: stop the run and close its window. */
  controlRun: oc
    .route({
      method: "POST",
      path: "/sites/runs/{runId}/control",
      tags: ["sites"],
      summary: "Confirm or cancel a sign-in",
    })
    .input(z.object({ runId: z.uuid(), action: z.enum(["confirm", "cancel"]) }))
    .output(siteRunSchema),
};

export const sitesContract = { bridge, sites };
