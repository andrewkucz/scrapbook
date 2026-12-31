/**
 * The one API surface (ADR 0013). Defined contract-first: the web app implements it, and the
 * web client, the Expo app and the OpenAPI spec (`/api/v1`) all derive from it.
 *
 * Workspace context: send `x-workspace-id` (or the web app's `sb_ws` cookie) to act in a
 * specific workspace; without it a request acts in the caller's first workspace.
 */
import { oc } from "@orpc/contract";
import type { ContractRouterClient, InferContractRouterOutputs } from "@orpc/contract";
import {
  fieldDefSchema,
  fieldListInputSchema,
  keySchema,
  typeSettingsSchema,
} from "@scrapbook/fields/defs";
import { filtersSchema } from "@scrapbook/fields/filters";
import { viewConfigSchema, viewKindSchema } from "@scrapbook/fields/views";
import { z } from "zod";

import { agentsContract } from "./agents";
import { dashboardContract, digestsContract } from "./dashboard";
import { enrichersContract } from "./enrichers";
import { feedbackContract } from "./feedback";
import { MAX_RESTORE_BYTES, filesContract } from "./files";
import { transferContract } from "./transfer";
import { automationContract } from "./automation";
import { inboxContract } from "./inbox";
import { integrations } from "./integrations";
import { mapContract } from "./map";
import { sitesContract } from "./sites";
import { viewsContract } from "./views";
import { weaverContract } from "./weaver";

export * from "./agents";
export * from "./dashboard";
export * from "./enrichers";
export * from "./feedback";
export * from "./files";
export * from "./transfer";
export * from "./automation";
export * from "./inbox";
export * from "./integrations";
export * from "./map";
export * from "./sites";
export * from "./views";
export * from "./weaver";

export const WORKSPACE_HEADER = "x-workspace-id";
/** The web app remembers the selected workspace in this cookie (read when the header is absent). */
export const WORKSPACE_COOKIE = "sb_ws";

export const workspaceSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  name: z.string(),
  icon: z.string().nullable(),
  settings: z.object({
    aiEnabled: z.boolean().optional(),
    hiddenFromSearch: z.boolean().optional(),
    /** LLM picks at or above this confidence apply without triage (default 0.6). */
    autoApplyThreshold: z.number().optional(),
    /** Scheduled whole-workspace export. */
    exportSchedule: z.enum(["off", "daily", "weekly"]).optional(),
    /** Scheduled exports kept (default 7). */
    exportKeep: z.number().int().optional(),
    /** Email purposes whose emails become one inbox item per link (default `["save"]`). */
    emailSplitPurposes: z.array(z.string()).optional(),
    /** Only accept email from these senders (`a@b.c` or `*@b.c`); empty = anyone. */
    emailAllowedSenders: z.array(z.string()).optional(),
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
        /** Whether the LLM is available on this server (OPENROUTER_API_KEY) and the classifier's model (`CLASSIFIER_MODEL`). */
        ai: z.object({ configured: z.boolean(), model: z.string() }),
        /**
         * Scrape Weaver (ADR 0038, 0039), which websites and OAuth accounts need: whether
         * `SCRAPE_WEAVER_URL` is set, its URL, and whether the current workspace is connected
         * to it.
         */
        weaver: z.object({
          configured: z.boolean(),
          url: z.string().nullable(),
          connected: z.boolean(),
        }),
      }),
    ),
};

const workspaceSettingsInput = z.object({
  aiEnabled: z.boolean().optional(),
  hiddenFromSearch: z.boolean().optional(),
  autoApplyThreshold: z.number().min(0).max(1).optional(),
  exportSchedule: z.enum(["off", "daily", "weekly"]).optional(),
  exportKeep: z.number().int().min(1).max(100).optional(),
  emailSplitPurposes: z
    .array(
      z
        .string()
        .regex(/^[a-z0-9._-]+$/i)
        .max(64),
    )
    .max(50)
    .optional(),
  emailAllowedSenders: z
    .array(
      z
        .string()
        .regex(/^(\*|[^@\s]+)@[^@\s]+$/, "Use a@b.c or *@b.c")
        .max(200),
    )
    .max(200)
    .optional(),
});

const workspaces = {
  list: oc
    .route({ method: "GET", path: "/workspaces", tags: ["workspaces"], summary: "List workspaces" })
    .output(z.array(workspaceSchema)),
  create: oc
    .route({
      method: "POST",
      path: "/workspaces",
      tags: ["workspaces"],
      summary: "Create a workspace",
    })
    .input(
      z.object({
        name: z.string().min(1).max(100),
        /** Defaults to a slug of the name. Immutable: it names the SQL schema `ws_<key>`. */
        key: keySchema.optional(),
        icon: z.string().max(32).nullish(),
        settings: workspaceSettingsInput.optional(),
      }),
    )
    .output(workspaceSchema),
  update: oc
    .route({
      method: "PATCH",
      path: "/workspaces/{id}",
      tags: ["workspaces"],
      summary: "Rename or reconfigure a workspace",
    })
    .input(
      z.object({
        id: z.uuid(),
        name: z.string().min(1).max(100).optional(),
        icon: z.string().max(32).nullish(),
        settings: workspaceSettingsInput.optional(),
      }),
    )
    .output(workspaceSchema),
  /**
   * Restores a workspace export (the zip, or its `workspace.json`) as a new workspace with
   * fresh ids (ADR 0026). Accounts aren't in exports; what needs one is listed in `warnings`.
   */
  restore: oc
    .route({
      method: "POST",
      path: "/workspaces/restore",
      tags: ["workspaces"],
      summary: "Restore a workspace export",
    })
    .input(
      z.object({
        file: z.file().max(MAX_RESTORE_BYTES),
        /** Defaults to "<exported name> (restored)". */
        name: z.string().min(1).max(100).optional(),
      }),
    )
    .output(
      z.object({
        workspace: workspaceSchema,
        counts: z.record(z.string(), z.number().int()),
        warnings: z.array(z.string()),
      }),
    ),
};

// ---------- Traits ----------

export const traitSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  version: z.number().int(),
  fields: z.array(fieldDefSchema),
  updatedAt: z.iso.datetime(),
});
export type Trait = z.infer<typeof traitSchema>;

export const outdatedTraitSchema = z.object({
  typeId: z.uuid(),
  typeName: z.string(),
  traitId: z.uuid(),
  traitName: z.string(),
  /** The oldest trait version among the type's copied fields. */
  copiedVersion: z.number().int(),
  version: z.number().int(),
});
export type OutdatedTrait = z.infer<typeof outdatedTraitSchema>;

export const TRAIT_CHANGE_PROPS = [
  "name",
  "key",
  "kind",
  "options",
  "required",
  "description",
] as const;

export const traitChangeSchema = z.object({
  /** Stable within a diff; pass back to `applyDiff`. */
  id: z.string(),
  /**
   * `add`: the trait has a field the type lacks. `update`: the type's copy differs.
   * `adopt`: the type has an untagged field with the same key; applying tags it and takes
   * the trait's definition. `remove`: the type has a field from the trait the trait dropped.
   */
  change: z.enum(["add", "update", "adopt", "remove"]),
  fieldKey: z.string(),
  /** For `update` and `adopt`: which properties differ. */
  props: z.array(z.enum(TRAIT_CHANGE_PROPS)),
  /** The type's field (missing for `add`). */
  before: fieldDefSchema.nullable(),
  /** The field after applying (missing for `remove`). */
  after: fieldDefSchema.nullable(),
  /** Set when applying would fail or lose data, e.g. a kind change that can't convert. */
  warning: z.string().nullable(),
});
export type TraitChange = z.infer<typeof traitChangeSchema>;

export const traitDiffSchema = z.object({
  trait: z.object({ id: z.uuid(), name: z.string(), version: z.number().int() }),
  type: z.object({ id: z.uuid(), name: z.string() }),
  /** Null when the type has no fields from the trait yet. */
  copiedVersion: z.number().int().nullable(),
  changes: z.array(traitChangeSchema),
});
export type TraitDiff = z.infer<typeof traitDiffSchema>;

const traitInput = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).nullish(),
  fields: fieldListInputSchema,
});

// ---------- Types ----------

export const typeDefSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  name: z.string(),
  icon: z.string().nullable(),
  version: z.number().int(),
  fields: z.array(fieldDefSchema),
  settings: typeSettingsSchema,
  /** Live records of this type. */
  recordCount: z.number().int(),
  /** Of which invalid ("needs fixing"). */
  invalidCount: z.number().int(),
  /** Plain-SQL view over this type's records, e.g. `ws_personal.my_type`. */
  sqlView: z.string(),
  updatedAt: z.iso.datetime(),
});
export type TypeDef = z.infer<typeof typeDefSchema>;

/** A ready-made type from the library (ADR 0030). */
export const typeTemplateSchema = z.object({
  key: z.string(),
  name: z.string(),
  icon: z.string(),
  description: z.string(),
  titleField: z.string(),
  fields: z.array(fieldDefSchema),
  views: z.array(z.object({ name: z.string(), kind: viewKindSchema, config: viewConfigSchema })),
});
export type TypeTemplate = z.infer<typeof typeTemplateSchema>;

export const fieldChangeSchema = z.object({
  fieldId: z.string(),
  fieldKey: z.string(),
  change: z.enum(["added", "removed", "renamed", "kindChanged", "optionsChanged"]),
  from: z.string().optional(),
  to: z.string().optional(),
});

const traits = {
  list: oc
    .route({ method: "GET", path: "/traits", tags: ["traits"], summary: "List traits" })
    .output(z.array(traitSchema)),
  create: oc
    .route({ method: "POST", path: "/traits", tags: ["traits"], summary: "Create a trait" })
    .input(traitInput.extend({ key: keySchema.optional() }))
    .output(traitSchema),
  /** Bumps the version. Types that copied the trait keep their copy. */
  update: oc
    .route({
      method: "PUT",
      path: "/traits/{id}",
      tags: ["traits"],
      summary: "Edit a trait (new version)",
    })
    .input(traitInput.extend({ id: z.uuid() }))
    .output(traitSchema),
  delete: oc
    .route({ method: "DELETE", path: "/traits/{id}", tags: ["traits"], summary: "Delete a trait" })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  /** Types whose copy of a trait is older than the trait (ADR 0025). */
  outdated: oc
    .route({
      method: "GET",
      path: "/traits/outdated",
      tags: ["traits"],
      summary: "Types with trait updates",
    })
    .output(z.array(outdatedTraitSchema)),
  /**
   * What applying the trait's current fields to a type would change. Also works for a type
   * that doesn't have the trait yet (every field is an `add`).
   */
  diff: oc
    .route({
      method: "GET",
      path: "/traits/{traitId}/diff/{typeId}",
      tags: ["traits"],
      summary: "Diff a trait against a type",
    })
    .input(z.object({ traitId: z.uuid(), typeId: z.uuid() }))
    .output(traitDiffSchema),
  /**
   * Applies the chosen changes through a normal type update (renames and kind changes
   * migrate records). Every field from the trait is marked as reviewed at `version`, so
   * changes left out stop showing as updates. 409 if the trait changed since `version`.
   */
  applyDiff: oc
    .route({
      method: "POST",
      path: "/traits/{traitId}/diff/{typeId}",
      tags: ["traits"],
      summary: "Apply trait changes to a type",
    })
    .input(
      z.object({
        traitId: z.uuid(),
        typeId: z.uuid(),
        version: z.number().int(),
        changeIds: z.array(z.string().max(80)).max(200),
      }),
    )
    .output(
      z.object({
        type: typeDefSchema,
        changes: z.array(fieldChangeSchema),
        jobId: z.string().nullable(),
      }),
    ),
};

const types = {
  list: oc
    .route({ method: "GET", path: "/types", tags: ["types"], summary: "List types" })
    .output(z.array(typeDefSchema)),
  /** The type library: ready-made types to copy into the workspace. */
  templates: oc
    .route({
      method: "GET",
      path: "/types/templates",
      tags: ["types"],
      summary: "List ready-made types",
    })
    .output(z.array(typeTemplateSchema)),
  /** Copies a template's fields and views. Adding it again makes a second, separate type. */
  addTemplate: oc
    .route({
      method: "POST",
      path: "/types/templates/{key}",
      tags: ["types"],
      summary: "Add a ready-made type",
    })
    .input(z.object({ key: keySchema }))
    .output(typeDefSchema),
  get: oc
    .route({ method: "GET", path: "/types/{id}", tags: ["types"], summary: "Get a type" })
    .input(z.object({ id: z.uuid() }))
    .output(typeDefSchema),
  /**
   * Trait fields are copied in first (with provenance), then `fields`. With `settings.list`
   * and no fields at all, the type is a plain list: one text field with the key `text`.
   */
  create: oc
    .route({ method: "POST", path: "/types", tags: ["types"], summary: "Create a type" })
    .input(
      z.object({
        name: z.string().min(1).max(100),
        key: keySchema.optional(),
        icon: z.string().max(32).nullish(),
        settings: typeSettingsSchema.optional(),
        traitIds: z.array(z.uuid()).default([]),
        fields: fieldListInputSchema.default([]),
      }),
    )
    .output(typeDefSchema),
  /**
   * Replaces the field list. Fields are matched by `id`: a changed key renames the data key,
   * a changed kind converts values (both in a background job; failures are flagged, not
   * dropped). Removed fields keep their data in JSONB; it's just no longer part of the type.
   */
  update: oc
    .route({ method: "PUT", path: "/types/{id}", tags: ["types"], summary: "Edit a type" })
    .input(
      z.object({
        id: z.uuid(),
        name: z.string().min(1).max(100),
        icon: z.string().max(32).nullish(),
        /** Replaces all settings; left out, they stay as they are. */
        settings: typeSettingsSchema.optional(),
        fields: fieldListInputSchema,
      }),
    )
    .output(
      z.object({
        type: typeDefSchema,
        changes: z.array(fieldChangeSchema),
        jobId: z.string().nullable(),
      }),
    ),
  /** Dry run of a kind change: how many existing values convert cleanly. */
  previewKindChange: oc
    .route({
      method: "POST",
      path: "/types/{id}/preview-kind-change",
      tags: ["types"],
      summary: "Preview converting a field to another kind",
    })
    .input(z.object({ id: z.uuid(), fieldId: z.string(), toField: fieldDefSchema }))
    .output(
      z.object({
        total: z.number().int(),
        converted: z.number().int(),
        failed: z.number().int(),
        samples: z.array(
          z.object({ recordId: z.uuid(), from: z.unknown(), to: z.unknown(), ok: z.boolean() }),
        ),
      }),
    ),
  /** A type with live records is refused, unless `withRecords` deletes them along with it. */
  delete: oc
    .route({
      method: "DELETE",
      path: "/types/{id}",
      tags: ["types"],
      summary: "Delete a type",
    })
    .input(
      z.object({
        id: z.uuid(),
        // Not `z.coerce`: that would read `?withRecords=false` as true.
        withRecords: z.union([z.boolean(), z.stringbool()]).optional(),
      }),
    )
    .output(z.object({ ok: z.boolean() })),
};

// ---------- Records ----------

export const recordIssueSchema = z.object({
  /** Field key the issue is about, if any. */
  field: z.string().nullable(),
  message: z.string(),
});

export const recordRefSchema = z.object({
  id: z.uuid(),
  title: z.string().nullable(),
  typeId: z.uuid().nullable(),
});
export type RecordRef = z.infer<typeof recordRefSchema>;

/** One enricher's run when the record was captured (ADR 0027). */
export const enrichmentOutcomeSchema = z.object({
  enricherId: z.string(),
  name: z.string(),
  status: z.enum(["applied", "skipped", "failed"]),
  changed: z.array(z.string()).optional(),
  reason: z.string().optional(),
  at: z.string(),
});
export type EnrichmentOutcome = z.infer<typeof enrichmentOutcomeSchema>;

export const recordSchema = z.object({
  id: z.uuid(),
  typeId: z.uuid().nullable(),
  title: z.string().nullable(),
  /** Keyed by field key. Relation fields hold record ids (stored in `links`). */
  data: z.record(z.string(), z.unknown()),
  valid: z.boolean(),
  issues: z.array(recordIssueSchema),
  /** Titles of linked records, per relation field key. */
  relations: z.record(z.string(), z.array(recordRefSchema)),
  /** Ids this record has elsewhere: from externalRef fields, and items destinations created. */
  externalRefs: z.array(
    z.object({
      provider: z.string(),
      externalId: z.string(),
      url: z.string().nullable(),
      origin: z.enum(["field", "action"]),
    }),
  ),
  /** Place in the type's manual order, once it has been given one (ADR 0043). */
  position: z.number().int().optional(),
  /** Automatic enrichment on capture, when it ran. */
  enrichment: z.array(enrichmentOutcomeSchema).optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type RecordItem = z.infer<typeof recordSchema>;

const records = {
  list: oc
    .route({ method: "GET", path: "/records", tags: ["records"], summary: "List records" })
    .input(
      z.object({
        typeId: z.uuid().optional(),
        /** Only records with `valid=false`. */
        needsFixing: z.coerce.boolean().optional(),
        /** Full-text search over titles. */
        search: z.string().max(200).optional(),
        /**
         * All must match, e.g. `filters[0][field]=status&filters[0][op]=in&filters[0][value]=done`.
         * Fields are named by key and need `typeId`; `_title`, `_createdAt` and `_updatedAt` don't.
         */
        filters: filtersSchema.optional(),
        /** Field key, or `_title` / `_createdAt` / `_updatedAt` / `_position` (the manual order). */
        sort: z.string().max(60).default("_updatedAt"),
        dir: z.enum(["asc", "desc"]).default("desc"),
        limit: z.coerce.number().int().min(1).max(500).default(100),
        offset: z.coerce.number().int().min(0).default(0),
      }),
    )
    .output(z.object({ items: z.array(recordSchema), total: z.number().int() })),
  get: oc
    .route({ method: "GET", path: "/records/{id}", tags: ["records"], summary: "Get a record" })
    .input(z.object({ id: z.uuid() }))
    .output(recordSchema),
  /** Lenient: invalid data still saves with `valid=false` (unless the type is strict). */
  create: oc
    .route({ method: "POST", path: "/records", tags: ["records"], summary: "Create a record" })
    .input(z.object({ typeId: z.uuid().nullable(), data: z.record(z.string(), z.unknown()) }))
    .output(recordSchema),
  /** Merges `data` into the record; a key set to null is removed. */
  update: oc
    .route({
      method: "PATCH",
      path: "/records/{id}",
      tags: ["records"],
      summary: "Update a record",
    })
    .input(z.object({ id: z.uuid(), data: z.record(z.string(), z.unknown()) }))
    .output(recordSchema),
  delete: oc
    .route({
      method: "DELETE",
      path: "/records/{id}",
      tags: ["records"],
      summary: "Delete a record",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  /**
   * Writes a manual order: the records in `ids` get ranks 1…n in `field` (a rank field of
   * the type). Records left out keep their rank. Used by ranked views after a drag.
   */
  rank: oc
    .route({
      method: "POST",
      path: "/records/rank",
      tags: ["records"],
      summary: "Set a manual order",
    })
    .input(
      z.object({
        typeId: z.uuid(),
        /** Field key of a rank field. */
        field: z.string().max(60),
        ids: z.array(z.uuid()).min(1).max(500),
      }),
    )
    .output(z.object({ updated: z.number().int() })),
  /**
   * Adds list items (ADR 0043): one record per text, which goes into the type's display
   * field. They go after the record `after`, first when it's null, last when it's left out.
   */
  addItems: oc
    .route({
      method: "POST",
      path: "/types/{typeId}/items",
      tags: ["records"],
      summary: "Add records from text",
    })
    .input(
      z.object({
        typeId: z.uuid(),
        texts: z.array(z.string().max(10_000)).min(1).max(500),
        after: z.uuid().nullable().optional(),
      }),
    )
    .output(z.object({ items: z.array(recordSchema) })),
  /** Sets the display field from text; blank text clears it. */
  setText: oc
    .route({
      method: "PUT",
      path: "/records/{id}/text",
      tags: ["records"],
      summary: "Set a record's text",
    })
    .input(z.object({ id: z.uuid(), text: z.string().max(10_000) }))
    .output(recordSchema),
  /** Moves the record in its type's manual order: after the record `after`, or first. */
  move: oc
    .route({
      method: "POST",
      path: "/records/{id}/move",
      tags: ["records"],
      summary: "Move a record in the manual order",
    })
    .input(z.object({ id: z.uuid(), after: z.uuid().nullable() }))
    .output(recordSchema),
};

export const contract = {
  system,
  me,
  workspaces,
  traits,
  types,
  records,
  ...integrations,
  ...inboxContract,
  ...automationContract,
  ...viewsContract,
  ...agentsContract,
  ...dashboardContract,
  ...digestsContract,
  ...transferContract,
  ...enrichersContract,
  ...feedbackContract,
  ...filesContract,
  ...sitesContract,
  ...weaverContract,
  ...mapContract,
};

export type Contract = typeof contract;
export type ApiClient = ContractRouterClient<Contract>;
export type ApiOutputs = InferContractRouterOutputs<Contract>;
