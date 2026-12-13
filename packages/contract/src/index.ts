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
import { z } from "zod";

import { agentsContract } from "./agents";
import { automationContract } from "./automation";
import { inboxContract } from "./inbox";
import { integrations } from "./integrations";
import { viewsContract } from "./views";

export * from "./agents";
export * from "./automation";
export * from "./inbox";
export * from "./integrations";
export * from "./views";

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
        /** Whether the classifier's LLM step is available on this server (OPENROUTER_API_KEY). */
        ai: z.object({ configured: z.boolean(), model: z.string() }),
      }),
    ),
};

const workspaceSettingsInput = z.object({
  aiEnabled: z.boolean().optional(),
  hiddenFromSearch: z.boolean().optional(),
  autoApplyThreshold: z.number().min(0).max(1).optional(),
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

const traitInput = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).nullish(),
  fields: fieldListInputSchema,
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
};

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

export const fieldChangeSchema = z.object({
  fieldId: z.string(),
  fieldKey: z.string(),
  change: z.enum(["added", "removed", "renamed", "kindChanged", "optionsChanged"]),
  from: z.string().optional(),
  to: z.string().optional(),
});

const types = {
  list: oc
    .route({ method: "GET", path: "/types", tags: ["types"], summary: "List types" })
    .output(z.array(typeDefSchema)),
  get: oc
    .route({ method: "GET", path: "/types/{id}", tags: ["types"], summary: "Get a type" })
    .input(z.object({ id: z.uuid() }))
    .output(typeDefSchema),
  /** Trait fields are copied in first (with provenance), then `fields`. */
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
  /** Only types without live records can be deleted. */
  delete: oc
    .route({
      method: "DELETE",
      path: "/types/{id}",
      tags: ["types"],
      summary: "Delete a type with no records",
    })
    .input(z.object({ id: z.uuid() }))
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
        /** Field key, or `_title` / `_createdAt` / `_updatedAt`. */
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
};

export type Contract = typeof contract;
export type ApiClient = ContractRouterClient<Contract>;
export type ApiOutputs = InferContractRouterOutputs<Contract>;
