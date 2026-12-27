/**
 * Enrichers (ADR 0024): fill a type's fields from an outside source — an HTTP API searched
 * by a query and looked up by id, or a ScrapeLoom definition run on the record's URL. They are
 * data, not code: services are presets with a JSONata mapping you bind to your type.
 */
import { oc } from "@orpc/contract";
import { z } from "zod";

const httpRequestConfig = z.object({
  method: z.enum(["GET", "POST"]).default("GET"),
  /** `{query}` and `{id}` are substituted (URL-encoded; `{id}` keeps slashes). */
  url: z.string().min(1).max(2_000),
  headers: z.record(z.string(), z.string()).optional(),
  /** JSONata over `{query}` or `{id}` → JSON body (POST). */
  body: z.string().max(5_000).optional(),
});

export const httpEnricherConfigSchema = z.object({
  search: httpRequestConfig
    .extend({
      /** JSONata over the response → the list of results. */
      results: z.string().min(1).max(2_000),
      /**
       * JSONata over one result → `{id, title, subtitle?, image?, url?}`. Without a lookup,
       * the result itself is the payload.
       */
      candidate: z.string().min(1).max(5_000),
    })
    .optional(),
  /** Fetches the full payload for a picked id. */
  lookup: httpRequestConfig
    .extend({
      /** JSONata over the response → payload (default: the response). */
      result: z.string().max(2_000).optional(),
    })
    .optional(),
  /** Link stored on the external ref, with `{id}`. */
  linkTemplate: z.string().max(2_000).optional(),
});

export const scrapeloomEnricherConfigSchema = z.object({
  /** A ScrapeLoom library definition that takes a `url`. */
  definition: z.string().min(1).max(100),
  /** URL field of the type to run it on (default: the first URL field). */
  urlField: z.string().max(60).optional(),
});

/** A website capability (ADR 0038) by key; `input` is JSONata giving its input. */
const capabilityCall = z.object({
  capability: z.string().min(1).max(80),
  input: z.string().min(1).max(5_000),
});

/**
 * `site`: a linked website's read capabilities, run in Scrape Weaver as the enricher's account
 * (one of the site's connections). The provider is the site's key.
 */
export const siteEnricherConfigSchema = z.object({
  /** `input` over `{query, record}`. */
  search: capabilityCall
    .extend({
      /** JSONata over the capability's output → the list of results. */
      results: z.string().min(1).max(2_000),
      /** JSONata over one result → `{id, title, subtitle?, image?, url?}`. */
      candidate: z.string().min(1).max(5_000),
    })
    .optional(),
  /** `input` over `{id, candidate}`. */
  lookup: capabilityCall.extend({ result: z.string().max(2_000).optional() }).optional(),
  linkTemplate: z.string().max(2_000).optional(),
});

export const enricherKindSchema = z.enum(["http", "scrapeloom", "site"]);

/**
 * Runs on capture (ADR 0027). `single`: apply only when the search finds exactly one
 * candidate (ScrapeLoom always does). `first`: apply the top candidate. Fills empty fields
 * only, unless the enricher overwrites.
 */
export const enricherAutoSchema = z.enum(["off", "single", "first"]);
export type EnricherAuto = z.infer<typeof enricherAutoSchema>;

export const enricherSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  provider: z.string(),
  kind: enricherKindSchema,
  config: z.record(z.string(), z.unknown()),
  typeId: z.uuid(),
  typeName: z.string().nullable(),
  refField: z.string().nullable(),
  query: z.string().nullable(),
  mapping: z.string(),
  accountId: z.uuid().nullable(),
  overwrite: z.boolean(),
  auto: enricherAutoSchema,
  updatedAt: z.iso.datetime(),
});
export type Enricher = z.infer<typeof enricherSchema>;

const enricherInput = z.object({
  name: z.string().min(1).max(200),
  provider: z
    .string()
    .min(1)
    .max(60)
    .regex(/^[a-z][a-z0-9_-]*$/, "Lowercase letters, digits, - and _"),
  kind: enricherKindSchema,
  config: z.record(z.string(), z.unknown()),
  typeId: z.uuid(),
  refField: z.string().max(60).nullish(),
  query: z.string().max(2_000).nullish(),
  mapping: z.string().min(1).max(20_000),
  accountId: z.uuid().nullish(),
  overwrite: z.boolean().optional(),
  auto: enricherAutoSchema.optional(),
});

export const enrichCandidateSchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  subtitle: z.string().nullable(),
  image: z.string().nullable(),
  url: z.string().nullable(),
  /** The raw result (the payload when there's no lookup step). */
  raw: z.unknown(),
});
export type EnrichCandidate = z.infer<typeof enrichCandidateSchema>;

export const enrichPresetSchema = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string(),
  provider: z.string(),
  kind: enricherKindSchema,
  config: z.record(z.string(), z.unknown()),
  query: z.string().nullable(),
  /** Example mapping; it names the field keys it assumes. */
  mapping: z.string(),
  /** How to get a key, when one is needed. */
  credential: z
    .object({ type: z.enum(["apiKey", "bearer"]), name: z.string().optional(), help: z.string() })
    .nullable(),
});

const enrichResultSchema = z.object({
  recordId: z.uuid(),
  /** Field keys whose values changed. */
  changed: z.array(z.string()),
});

const enrichers = {
  list: oc
    .route({ method: "GET", path: "/enrichers", tags: ["enrichers"], summary: "List enrichers" })
    .input(z.object({ typeId: z.uuid().optional() }))
    .output(z.array(enricherSchema)),
  get: oc
    .route({
      method: "GET",
      path: "/enrichers/{id}",
      tags: ["enrichers"],
      summary: "Get an enricher",
    })
    .input(z.object({ id: z.uuid() }))
    .output(enricherSchema),
  create: oc
    .route({ method: "POST", path: "/enrichers", tags: ["enrichers"], summary: "Add an enricher" })
    .input(enricherInput)
    .output(enricherSchema),
  update: oc
    .route({
      method: "PUT",
      path: "/enrichers/{id}",
      tags: ["enrichers"],
      summary: "Edit an enricher",
    })
    .input(enricherInput.extend({ id: z.uuid() }))
    .output(enricherSchema),
  delete: oc
    .route({
      method: "DELETE",
      path: "/enrichers/{id}",
      tags: ["enrichers"],
      summary: "Delete an enricher",
    })
    .input(z.object({ id: z.uuid() }))
    .output(z.object({ ok: z.boolean() })),
  /** Ready-made configs for common services, and the ScrapeLoom definitions available. */
  presets: oc
    .route({
      method: "GET",
      path: "/enrichers/presets",
      tags: ["enrichers"],
      summary: "Enricher presets",
    })
    .input(z.object({}))
    .output(
      z.object({
        presets: z.array(enrichPresetSchema),
        definitions: z.array(z.object({ name: z.string(), description: z.string() })),
      }),
    ),
  /** Candidates for a record (HTTP search), or the single ScrapeLoom result. */
  search: oc
    .route({
      method: "POST",
      path: "/enrichers/{id}/search",
      tags: ["enrichers"],
      summary: "Search for a record's match",
    })
    .input(z.object({ id: z.uuid(), recordId: z.uuid(), query: z.string().max(500).nullish() }))
    .output(z.object({ query: z.string().nullable(), candidates: z.array(enrichCandidateSchema) })),
  /** What applying a candidate would change. Nothing is written. */
  preview: oc
    .route({
      method: "POST",
      path: "/enrichers/{id}/preview",
      tags: ["enrichers"],
      summary: "Preview an enrichment",
    })
    .input(z.object({ id: z.uuid(), recordId: z.uuid(), candidate: enrichCandidateSchema }))
    .output(
      z.object({
        payload: z.unknown(),
        changes: z.array(
          z.object({
            field: z.string(),
            name: z.string(),
            from: z.unknown(),
            to: z.unknown(),
            /** Applied by default (empty field, or the enricher overwrites). */
            apply: z.boolean(),
          }),
        ),
        errors: z.array(z.string()),
      }),
    ),
  /** Applies a candidate (only `fields`, when given) and stores the external ref. */
  apply: oc
    .route({
      method: "POST",
      path: "/enrichers/{id}/apply",
      tags: ["enrichers"],
      summary: "Enrich a record",
    })
    .input(
      z.object({
        id: z.uuid(),
        recordId: z.uuid(),
        candidate: enrichCandidateSchema,
        fields: z.array(z.string()).optional(),
      }),
    )
    .output(enrichResultSchema),
  /** Looks the stored external ref up again and fills fields (no search). */
  refresh: oc
    .route({
      method: "POST",
      path: "/enrichers/{id}/refresh",
      tags: ["enrichers"],
      summary: "Refresh a record from its external ref",
    })
    .input(z.object({ id: z.uuid(), recordId: z.uuid() }))
    .output(enrichResultSchema),
};

export const enrichersContract = { enrichers };
