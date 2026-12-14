/**
 * Dashboard tiles (ADR 0025): each tile is a query plus a template, rendered on read.
 * `records` lists matching records, `count` counts them, `inbox` shows inbox health.
 * Filters and templates are JSONata over `{record, workspace, today, now}`.
 */
import { oc } from "@orpc/contract";
import { z } from "zod";

export const TILE_KINDS = ["records", "count", "inbox"] as const;
export const tileKindSchema = z.enum(TILE_KINDS);
export type TileKind = z.infer<typeof tileKindSchema>;

export const tileConfigSchema = z.object({
  /** Required for `records` and `count`. */
  typeId: z.uuid().nullish(),
  /** JSONata condition; records where it isn't `true` are left out. */
  filter: z.string().max(2000).nullish(),
  /** A field key, or `_title`, `_createdAt`, `_updatedAt`. */
  sort: z.object({ field: z.string().min(1).max(64), dir: z.enum(["asc", "desc"]) }).nullish(),
  /** `records` only: how many to show. */
  limit: z.number().int().min(1).max(50).nullish(),
  /** `records` only: JSONata → one line of text under the title. */
  template: z.string().max(2000).nullish(),
  /** `inbox` only: the window for "routed by rule vs by hand". */
  days: z.number().int().min(1).max(365).nullish(),
});
export type TileConfig = z.infer<typeof tileConfigSchema>;

export const tileSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: tileKindSchema,
  config: tileConfigSchema,
  position: z.number().int(),
  updatedAt: z.iso.datetime(),
});
export type Tile = z.infer<typeof tileSchema>;

export const inboxHealthSchema = z.object({
  /** Waiting on a person: `triage` plus agent proposals. */
  untriaged: z.number().int(),
  /** Captured but not classified yet. */
  pending: z.number().int(),
  failed: z.number().int(),
  days: z.number().int(),
  /** Final decisions in the window, by who made them. */
  byRule: z.number().int(),
  byModel: z.number().int(),
  byHand: z.number().int(),
});
export type InboxHealth = z.infer<typeof inboxHealthSchema>;

export const renderedTileSchema = z.object({
  tile: tileSchema,
  /** `records`: the first `limit` matches. */
  records: z
    .array(z.object({ id: z.uuid(), title: z.string().nullable(), line: z.string().nullable() }))
    .optional(),
  /** `records` and `count`: how many matched. */
  total: z.number().int().optional(),
  /** True when the type had more records than a tile looks at (counts are a floor). */
  truncated: z.boolean().optional(),
  inbox: inboxHealthSchema.optional(),
  /** A filter or template that failed; the tile renders empty with this message. */
  error: z.string().nullable(),
});
export type RenderedTile = z.infer<typeof renderedTileSchema>;

const tileInput = z.object({
  name: z.string().min(1).max(100),
  kind: tileKindSchema,
  config: tileConfigSchema.default({}),
});

/** IANA zone used for `today`; defaults to UTC. */
const timeZone = z.string().max(64).optional();

const dashboard = {
  tiles: oc
    .route({ method: "GET", path: "/dashboard/tiles", tags: ["dashboard"], summary: "List tiles" })
    .output(z.array(tileSchema)),
  create: oc
    .route({ method: "POST", path: "/dashboard/tiles", tags: ["dashboard"], summary: "Add a tile" })
    .input(tileInput)
    .output(tileSchema),
  update: oc
    .route({
      method: "PUT",
      path: "/dashboard/tiles/{id}",
      tags: ["dashboard"],
      summary: "Edit a tile",
    })
    .input(tileInput.extend({ id: z.uuid() }))
    .output(tileSchema),
  delete: oc
    .route({
      method: "DELETE",
      path: "/dashboard/tiles/{id}",
      tags: ["dashboard"],
      summary: "Delete a tile",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  reorder: oc
    .route({
      method: "POST",
      path: "/dashboard/tiles/reorder",
      tags: ["dashboard"],
      summary: "Reorder tiles",
    })
    .input(z.object({ ids: z.array(z.uuid()).max(100) }))
    .output(z.array(tileSchema)),
  /** Every tile with its content. A failing tile reports `error`; the others still render. */
  render: oc
    .route({
      method: "GET",
      path: "/dashboard",
      tags: ["dashboard"],
      summary: "Render the dashboard",
    })
    .input(z.object({ timeZone }))
    .output(z.array(renderedTileSchema)),
  /** Renders an unsaved tile (the editor's live preview). */
  preview: oc
    .route({
      method: "POST",
      path: "/dashboard/preview",
      tags: ["dashboard"],
      summary: "Preview a tile",
    })
    .input(tileInput.extend({ timeZone }))
    .output(renderedTileSchema),
};

export const dashboardContract = { dashboard };

// ---------- Digests ----------

export const digestScheduleSchema = z.enum(["daily", "weekly"]);

export const digestSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  destinationId: z.uuid(),
  destinationName: z.string().nullable(),
  /** Tiles in order; empty = every tile on the dashboard. */
  tileIds: z.array(z.uuid()),
  schedule: digestScheduleSchema,
  /** Local hour, 0–23. */
  hour: z.number().int(),
  /** Weekly only: 0 = Sunday … 6 = Saturday. */
  weekday: z.number().int(),
  timeZone: z.string(),
  skipEmpty: z.boolean(),
  enabled: z.boolean(),
  lastSentAt: z.iso.datetime().nullable(),
  lastRunId: z.uuid().nullable(),
  updatedAt: z.iso.datetime(),
});
export type Digest = z.infer<typeof digestSchema>;

const digestInput = z.object({
  name: z.string().min(1).max(100),
  destinationId: z.uuid(),
  tileIds: z.array(z.uuid()).max(50).default([]),
  schedule: digestScheduleSchema.default("daily"),
  hour: z.number().int().min(0).max(23).default(8),
  weekday: z.number().int().min(0).max(6).default(1),
  timeZone: z.string().min(1).max(64).default("UTC"),
  skipEmpty: z.boolean().default(true),
  enabled: z.boolean().default(true),
});

/** What a destination mapping sees as `digest`. */
export const digestPayloadSchema = z.object({
  name: z.string(),
  /** `YYYY-MM-DD` in the digest's time zone. */
  date: z.string(),
  /** Markdown: a heading per tile, a bullet per record. */
  text: z.string(),
  /** True when every tile is empty. */
  empty: z.boolean(),
  tiles: z.array(
    z.object({
      name: z.string(),
      kind: tileKindSchema,
      total: z.number().int().nullable(),
      records: z.array(
        z.object({ id: z.uuid(), title: z.string().nullable(), line: z.string().nullable() }),
      ),
      inbox: inboxHealthSchema.nullable(),
      error: z.string().nullable(),
    }),
  ),
});
export type DigestPayload = z.infer<typeof digestPayloadSchema>;

const digestsApi = {
  list: oc
    .route({ method: "GET", path: "/digests", tags: ["digests"], summary: "List digests" })
    .output(z.array(digestSchema)),
  create: oc
    .route({ method: "POST", path: "/digests", tags: ["digests"], summary: "Add a digest" })
    .input(digestInput)
    .output(digestSchema),
  update: oc
    .route({ method: "PUT", path: "/digests/{id}", tags: ["digests"], summary: "Edit a digest" })
    .input(digestInput.extend({ id: z.uuid() }))
    .output(digestSchema),
  delete: oc
    .route({
      method: "DELETE",
      path: "/digests/{id}",
      tags: ["digests"],
      summary: "Delete a digest",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  /** The payload and what the destination's mapping makes of it, without sending. */
  preview: oc
    .route({
      method: "POST",
      path: "/digests/{id}/preview",
      tags: ["digests"],
      summary: "Preview a digest",
    })
    .input(z.object({ id: z.uuid() }))
    .output(
      z.object({
        payload: digestPayloadSchema,
        input: z.unknown().nullable(),
        issues: z.array(z.object({ path: z.string(), message: z.string() })),
      }),
    ),
  /** Sends now, even when empty. Returns the run id. */
  send: oc
    .route({
      method: "POST",
      path: "/digests/{id}/send",
      tags: ["digests"],
      summary: "Send a digest now",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ runId: z.uuid() })),
};

export const digestsContract = { digests: digestsApi };
