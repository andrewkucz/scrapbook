/**
 * Phase 3 procedures: the URL inbox (ADR 0005), routes and rules, the classifier's decision
 * log (ADR 0010).
 *
 * Inbox item statuses:
 * - `new`: captured; normalization, signals and classification are queued.
 * - `triage`: waiting for a decision. `suggestion` holds the classifier's pick, if any.
 * - `done`: a route was applied (record created and/or destination called).
 * - `failed`: applying failed, e.g. the destination rejected it (a sign of misclassification).
 *   It can be decided again.
 * - `dismissed`: thrown away by hand.
 */
import { oc } from "@orpc/contract";
import { keySchema } from "@scrapbook/fields/defs";
import { z } from "zod";

// ---------- Routes ----------

export const routeSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  label: z.string(),
  description: z.string().nullable(),
  /** Example URLs or phrases that belong here; shown to the classifier. */
  examples: z.array(z.string()),
  parentId: z.uuid().nullable(),
  /** Labels from the root, e.g. ["Later", "Watch"]. */
  path: z.array(z.string()),
  /** Groups have children; the classifier always ends on a leaf. */
  isGroup: z.boolean(),
  /** Create a record of this type… */
  typeId: z.uuid().nullable(),
  typeName: z.string().nullable(),
  /** …and/or send to this destination. With neither, an untyped record is saved. */
  destinationId: z.uuid().nullable(),
  destinationName: z.string().nullable(),
  /**
   * JSONata over `{url, signals, item}` → the new record's data. Null = automatic (title,
   * URL and image fields are filled from the signals).
   */
  recordMap: z.string().nullable(),
  /** Overrides the workspace's LLM auto-apply threshold. */
  autoApplyThreshold: z.number().min(0).max(1).nullable(),
  position: z.number().int(),
  updatedAt: z.iso.datetime(),
});
export type Route = z.infer<typeof routeSchema>;

const routeInput = z.object({
  label: z.string().min(1).max(100),
  description: z.string().max(1000).nullish(),
  examples: z.array(z.string().max(500)).max(20).optional(),
  parentId: z.uuid().nullish(),
  typeId: z.uuid().nullish(),
  destinationId: z.uuid().nullish(),
  recordMap: z.string().max(10_000).nullish(),
  autoApplyThreshold: z.number().min(0).max(1).nullish(),
  position: z.number().int().optional(),
});

const routes = {
  list: oc
    .route({ method: "GET", path: "/routes", tags: ["routes"], summary: "List routes" })
    .output(z.array(routeSchema)),
  create: oc
    .route({ method: "POST", path: "/routes", tags: ["routes"], summary: "Add a route" })
    .input(routeInput.extend({ key: keySchema.optional() }))
    .output(routeSchema),
  update: oc
    .route({ method: "PUT", path: "/routes/{id}", tags: ["routes"], summary: "Edit a route" })
    .input(routeInput.extend({ id: z.uuid() }))
    .output(routeSchema),
  /** Fails with 409 while rules point at the route. Children are deleted with it. */
  delete: oc
    .route({ method: "DELETE", path: "/routes/{id}", tags: ["routes"], summary: "Delete a route" })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  /** The automatic record mapping for a type, as an editable starting point. */
  suggestRecordMap: oc
    .route({
      method: "GET",
      path: "/routes/suggest-record-map",
      tags: ["routes"],
      summary: "Suggest a record mapping for a type",
    })
    .input(z.object({ typeId: z.uuid() }))
    .output(z.object({ mapping: z.string() })),
  /**
   * Adds the starter routes and rules (seed data: a few example routes, one group, and host
   * rules). Existing keys are skipped. Targets are left for the user to set.
   */
  addStarter: oc
    .route({
      method: "POST",
      path: "/routes/starter",
      tags: ["routes"],
      summary: "Add the starter routes and rules",
    })
    .output(z.object({ routes: z.number().int(), rules: z.number().int() })),
};

// ---------- Rules ----------

export const ruleOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("route"), routeId: z.uuid() }),
  z.object({ kind: z.literal("narrow"), routeIds: z.array(z.uuid()).min(1) }),
]);
export type RuleOutcome = z.infer<typeof ruleOutcomeSchema>;

export const ruleSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Lower runs first. */
  priority: z.number().int(),
  /** JSONata over `{url, host, path, query, text, source, signals}`; truthy = match. */
  condition: z.string(),
  outcome: ruleOutcomeSchema,
  enabled: z.boolean(),
  /** Items this rule decided or narrowed in the last 30 days. */
  hits: z.number().int(),
  updatedAt: z.iso.datetime(),
});
export type Rule = z.infer<typeof ruleSchema>;

const ruleInput = z.object({
  name: z.string().min(1).max(200),
  priority: z.number().int().optional(),
  condition: z.string().min(1).max(5_000),
  outcome: ruleOutcomeSchema,
  enabled: z.boolean().optional(),
});

/** What rule conditions see. */
export const ruleContextSchema = z.object({
  url: z.string().nullable(),
  host: z.string().nullable(),
  path: z.string().nullable(),
  query: z.record(z.string(), z.string()),
  text: z.string().nullable(),
  source: z.record(z.string(), z.unknown()),
  signals: z.record(z.string(), z.unknown()),
});

/** "The last 5 links from this host went to X — make a rule?" */
export const ruleSuggestionSchema = z.object({
  /** Stable id for dismissing: `host:<host>→<routeId>`. */
  key: z.string(),
  host: z.string(),
  routeId: z.uuid(),
  routePath: z.array(z.string()),
  /** Items from this host filed to the route. */
  count: z.number().int(),
  /** Items from this host filed anywhere (count/total = agreement). */
  total: z.number().int(),
  /** The condition and outcome to create, ready for `rules.create`. */
  rule: z.object({ name: z.string(), condition: z.string(), outcome: ruleOutcomeSchema }),
  lastAt: z.iso.datetime(),
});
export type RuleSuggestion = z.infer<typeof ruleSuggestionSchema>;

const rules = {
  list: oc
    .route({ method: "GET", path: "/rules", tags: ["rules"], summary: "List rules" })
    .output(z.array(ruleSchema)),
  create: oc
    .route({ method: "POST", path: "/rules", tags: ["rules"], summary: "Add a rule" })
    .input(ruleInput)
    .output(ruleSchema),
  update: oc
    .route({ method: "PUT", path: "/rules/{id}", tags: ["rules"], summary: "Edit a rule" })
    .input(ruleInput.extend({ id: z.uuid() }))
    .output(ruleSchema),
  delete: oc
    .route({ method: "DELETE", path: "/rules/{id}", tags: ["rules"], summary: "Delete a rule" })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  /**
   * Hosts whose items keep going to the same route by hand or by the LLM, with no rule yet
   * (at least 3 items, 80% agreement, last 90 days).
   */
  suggestions: oc
    .route({
      method: "GET",
      path: "/rules/suggestions",
      tags: ["rules"],
      summary: "Suggested rules from the decision log",
    })
    .output(z.array(ruleSuggestionSchema)),
  dismissSuggestion: oc
    .route({
      method: "POST",
      path: "/rules/suggestions/dismiss",
      tags: ["rules"],
      summary: "Stop suggesting a rule",
    })
    .input(z.object({ key: z.string().max(500) }))
    .output(z.object({ ok: z.boolean() })),
  /**
   * Evaluates a condition against an inbox item's context, or a URL's (normalized only; no
   * network). Also says which saved rule would decide it.
   */
  test: oc
    .route({ method: "POST", path: "/rules/test", tags: ["rules"], summary: "Test a condition" })
    .input(
      z.object({
        condition: z.string().max(5_000).nullish(),
        inboxItemId: z.uuid().nullish(),
        url: z.string().max(4_000).nullish(),
      }),
    )
    .output(
      z.object({
        context: ruleContextSchema,
        matched: z.boolean().nullable(),
        error: z.string().nullable(),
        /** The saved rules' verdict: the first route rule that matches, and narrows before it. */
        outcome: z.object({
          ruleId: z.uuid().nullable(),
          routeId: z.uuid().nullable(),
          candidates: z.array(z.uuid()),
        }),
      }),
    ),
};

// ---------- Inbox ----------

export const inboxStatusSchema = z.enum(["new", "triage", "done", "failed", "dismissed"]);
export type InboxStatus = z.infer<typeof inboxStatusSchema>;

export const suggestionSchema = z.object({
  routeId: z.uuid(),
  /** 0..1; 1 for rules. */
  confidence: z.number(),
  reason: z.string().nullable(),
  decidedBy: z.enum(["rule", "llm"]),
  ruleId: z.uuid().nullable(),
  /** Set when a route was chosen automatically but its destination requires approval. */
  needsApproval: z.boolean(),
});
export type Suggestion = z.infer<typeof suggestionSchema>;

export const signalsSchema = z
  .object({
    title: z.string().nullish(),
    description: z.string().nullish(),
    siteName: z.string().nullish(),
    image: z.string().nullish(),
    /** Open Graph `og:type`. */
    ogType: z.string().nullish(),
    /** Every schema.org `@type` in the page's JSON-LD. */
    jsonLdTypes: z.array(z.string()).nullish(),
    /** oEmbed caption/title (e.g. a video's caption and hashtags). */
    caption: z.string().nullish(),
    author: z.string().nullish(),
    provider: z.string().nullish(),
    /** The URL short links resolved to, when different. */
    resolvedUrl: z.string().nullish(),
    /** Definitions that ran, and those that failed (signals never block capture). */
    sources: z.array(z.string()).nullish(),
    errors: z.array(z.object({ source: z.string(), message: z.string() })).nullish(),
  })
  .catchall(z.unknown());
export type Signals = z.infer<typeof signalsSchema>;

/**
 * An agent's proposal (ADR 0022). Agents never write directly: a proposal is an inbox item in
 * triage, and nothing happens until a person accepts it.
 */
export const proposalSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("record"),
    typeId: z.uuid(),
    typeName: z.string().nullable(),
    /** Normalized record data, as it would be saved. */
    data: z.record(z.string(), z.unknown()),
    /** Validation problems the data would have (it still saves leniently). */
    issues: z.array(z.object({ field: z.string().nullable(), message: z.string() })),
  }),
  z.object({
    kind: z.literal("send"),
    destinationId: z.uuid(),
    destinationName: z.string().nullable(),
    recordId: z.uuid().nullable(),
    url: z.string().nullable(),
  }),
]);
export type Proposal = z.infer<typeof proposalSchema>;

export const inboxItemSchema = z.object({
  id: z.uuid(),
  url: z.string().nullable(),
  normalizedUrl: z.string().nullable(),
  host: z.string().nullable(),
  text: z.string().nullable(),
  /** Best display title: signals title, else the URL. */
  title: z.string().nullable(),
  source: z.record(z.string(), z.unknown()),
  status: inboxStatusSchema,
  signals: signalsSchema,
  /** Leaf routes still possible after rules (all leaves if no rule narrowed). */
  candidates: z.array(z.uuid()),
  suggestion: suggestionSchema.nullable(),
  /** The applied route. */
  routeId: z.uuid().nullable(),
  recordId: z.uuid().nullable(),
  runId: z.uuid().nullable(),
  runStatus: z.string().nullable(),
  error: z.string().nullable(),
  /** An earlier item with the same normalized URL. */
  duplicateOf: z
    .object({ id: z.uuid(), status: inboxStatusSchema, createdAt: z.iso.datetime() })
    .nullable(),
  /** A rule in another of your workspaces matched: the item probably belongs there. */
  otherWorkspace: z.object({ id: z.uuid(), name: z.string(), ruleName: z.string() }).nullable(),
  /** Set for items an agent proposed; accept with the `accept` decision. */
  proposal: proposalSchema.nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type InboxItem = z.infer<typeof inboxItemSchema>;

export const sightingSchema = z.object({
  kind: z.enum(["inbox", "record", "run"]),
  id: z.uuid(),
  workspaceId: z.uuid(),
  workspaceName: z.string(),
  /** Item title, record title, or destination name. */
  title: z.string().nullable(),
  /** Inbox or run status; null for records. */
  status: z.string().nullable(),
  at: z.iso.datetime(),
});
export type Sighting = z.infer<typeof sightingSchema>;

export const triageDecisionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("route"), routeId: z.uuid() }),
  /** "Just save": an untyped record with the URL and title. */
  z.object({ kind: z.literal("save") }),
  z.object({ kind: z.literal("dismiss") }),
  /**
   * Accepts an agent's proposal: creates the record (with `data` if you edited it) or
   * queues the send.
   */
  z.object({ kind: z.literal("accept"), data: z.record(z.string(), z.unknown()).optional() }),
]);
export type TriageDecision = z.infer<typeof triageDecisionSchema>;

const inbox = {
  /**
   * Captures a URL (or text containing one) immediately; processing happens in the background.
   * Never fails for a well-formed request.
   */
  capture: oc
    .route({
      method: "POST",
      path: "/inbox",
      tags: ["inbox"],
      summary: "Capture a URL or text into the inbox",
    })
    .input(
      z
        .object({
          url: z.string().max(4_000).nullish(),
          text: z.string().max(20_000).nullish(),
          /** Where it came from, e.g. `{kind: "share", app: "Safari"}`. `kind` defaults to `api`. */
          source: z.record(z.string(), z.unknown()).optional(),
        })
        .refine((v) => !!(v.url?.trim() || v.text?.trim()), "Send a url or text"),
    )
    .output(inboxItemSchema),
  /**
   * Inbound email (ADR 0028): raw MIME from a mail relay (e.g. a Cloudflare Email Worker).
   * The recipient's local part is the purpose (`source.purpose` for rules); `purpose+key@`
   * picks the workspace. Never fails on content: a rejected sender returns `accepted: false`.
   */
  email: oc
    .route({
      method: "POST",
      path: "/inbox/email",
      tags: ["inbox"],
      summary: "Receive an email into the inbox",
    })
    .input(
      z.object({
        raw: z.string().min(1).max(30_000_000),
        /** Envelope recipient; defaults to the message's first To/Cc address. */
        to: z.string().max(320).nullish(),
      }),
    )
    .output(
      z.object({
        accepted: z.boolean(),
        reason: z.string().nullable(),
        purpose: z.string(),
        workspaceId: z.uuid().nullable(),
        items: z.array(inboxItemSchema),
      }),
    ),
  list: oc
    .route({ method: "GET", path: "/inbox", tags: ["inbox"], summary: "List inbox items" })
    .input(
      z.object({
        /** `open` = new + triage + failed. */
        status: z.union([inboxStatusSchema, z.literal("open"), z.literal("all")]).default("open"),
        search: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      }),
    )
    .output(
      z.object({
        items: z.array(inboxItemSchema),
        total: z.number().int(),
        counts: z.record(inboxStatusSchema, z.number().int()),
      }),
    ),
  get: oc
    .route({ method: "GET", path: "/inbox/{id}", tags: ["inbox"], summary: "Get an inbox item" })
    .input(z.object({ id: z.uuid() }))
    .output(inboxItemSchema),
  /**
   * One tap in triage: apply a route (record and/or destination), just save, or dismiss.
   * `remember: "host"` also adds a rule sending this host to the chosen route.
   */
  decide: oc
    .route({
      method: "POST",
      path: "/inbox/{id}/decide",
      tags: ["inbox"],
      summary: "Decide an inbox item",
    })
    .input(
      z.object({
        id: z.uuid(),
        decision: triageDecisionSchema,
        remember: z.enum(["host"]).nullish(),
      }),
    )
    .output(inboxItemSchema),
  /** Moves the item to another of your workspaces and processes it there. */
  move: oc
    .route({
      method: "POST",
      path: "/inbox/{id}/move",
      tags: ["inbox"],
      summary: "Move an inbox item to another workspace",
    })
    .input(z.object({ id: z.uuid(), workspaceId: z.uuid() }))
    .output(inboxItemSchema),
  /** Runs normalization, signals and the classifier again. */
  reprocess: oc
    .route({
      method: "POST",
      path: "/inbox/{id}/reprocess",
      tags: ["inbox"],
      summary: "Process an inbox item again",
    })
    .input(z.object({ id: z.uuid() }))
    .output(inboxItemSchema),
  delete: oc
    .route({
      method: "DELETE",
      path: "/inbox/{id}",
      tags: ["inbox"],
      summary: "Delete an inbox item",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  /**
   * "Where have I seen this URL?": other inbox items, records and sends with the same URL,
   * across your workspaces (except ones hidden from search).
   */
  sightings: oc
    .route({
      method: "GET",
      path: "/inbox/{id}/sightings",
      tags: ["inbox"],
      summary: "Where else this URL appears",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.array(sightingSchema)),
  /** Inbox health: open counts and how items were routed in the last 30 days. */
  stats: oc
    .route({ method: "GET", path: "/inbox/stats", tags: ["inbox"], summary: "Inbox health" })
    .output(
      z.object({
        open: z.record(inboxStatusSchema, z.number().int()),
        decided: z.object({
          rule: z.number().int(),
          llm: z.number().int(),
          user: z.number().int(),
        }),
      }),
    ),
};

// ---------- Decision log ----------

export const decisionSchema = z.object({
  id: z.uuid(),
  inboxItemId: z.uuid().nullable(),
  url: z.string().nullable(),
  signals: signalsSchema,
  candidates: z.array(z.object({ id: z.uuid(), label: z.string() })),
  suggestion: z
    .object({
      routeId: z.uuid().nullable(),
      routeLabel: z.string().nullable(),
      confidence: z.number().nullable(),
      reason: z.string().nullable(),
    })
    .nullable(),
  model: z.string().nullable(),
  decidedBy: z.enum(["rule", "llm", "user"]),
  ruleId: z.uuid().nullable(),
  ruleName: z.string().nullable(),
  finalRouteId: z.uuid().nullable(),
  /** Route label, or "Just save" / "Dismissed". */
  finalLabel: z.string().nullable(),
  createdAt: z.iso.datetime(),
});
export type Decision = z.infer<typeof decisionSchema>;

const decisions = {
  list: oc
    .route({ method: "GET", path: "/decisions", tags: ["decisions"], summary: "The decision log" })
    .input(
      z.object({
        inboxItemId: z.uuid().optional(),
        decidedBy: z.enum(["rule", "llm", "user"]).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      }),
    )
    .output(z.object({ items: z.array(decisionSchema), total: z.number().int() })),
};

// ---------- Classifier evals ----------

export const evalCaseSchema = z.object({
  decisionId: z.uuid(),
  url: z.string().nullable(),
  title: z.string().nullable(),
  expectedRouteId: z.uuid(),
  predictedRouteId: z.uuid().nullable(),
  confidence: z.number().nullable(),
  correct: z.boolean(),
  error: z.string().nullable(),
});

export const evalSchema = z.object({
  id: z.uuid(),
  model: z.string(),
  status: z.enum(["queued", "running", "done", "failed"]),
  /** Decisions replayed. */
  total: z.number().int(),
  done: z.number().int(),
  correct: z.number().int(),
  /** Auto-apply threshold the metrics below use. */
  threshold: z.number(),
  /** Cases at or above the threshold (would have been auto-applied)… */
  confident: z.number().int(),
  /** …and how many of those were right. */
  confidentCorrect: z.number().int(),
  perRoute: z.array(
    z.object({
      routeId: z.uuid(),
      path: z.array(z.string()),
      total: z.number().int(),
      correct: z.number().int(),
    }),
  ),
  cases: z.array(evalCaseSchema),
  error: z.string().nullable(),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
});
export type ClassifierEval = z.infer<typeof evalSchema>;

const evals = {
  list: oc
    .route({ method: "GET", path: "/evals", tags: ["decisions"], summary: "Classifier evals" })
    .output(z.array(evalSchema.omit({ cases: true }))),
  get: oc
    .route({ method: "GET", path: "/evals/{id}", tags: ["decisions"], summary: "One eval" })
    .input(z.object({ id: z.uuid() }))
    .output(evalSchema),
  /**
   * Replays your hand-made decisions (the ground truth) against a model, in the background.
   * Each case is one LLM call, so this costs money: `limit` caps it.
   */
  start: oc
    .route({ method: "POST", path: "/evals", tags: ["decisions"], summary: "Evaluate a model" })
    .input(
      z.object({
        model: z.string().max(200).optional(),
        limit: z.number().int().min(1).max(500).default(50),
      }),
    )
    .output(evalSchema),
};

export const inboxContract = { routes, rules, inbox, decisions, evals };
