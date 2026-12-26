/**
 * Site capabilities (ADR 0035): one thing a site can do for you, as data. A capability has a
 * stable key within its site (`orders.list`), an effect, input and output as JSON Schema, and an
 * execution:
 *
 * - `http`: a request template (`{{input.x}}`, `{{prelude.y}}`), an optional prelude that fetches
 *   a page first and extracts values (a CSRF token…), a response mapping (JSONata) and optional
 *   pagination. Runs on the hub with the account's session.
 * - `browser`: steps from the sign-in vocabulary plus `select` and `extract`, then a JSONata
 *   mapping over what was extracted. Runs in the bridge with the session restored.
 *
 * Like sign-in definitions, capabilities hold no secrets and run no code: templates only
 * substitute values, and browser steps are a closed set. Requests stay on the site's domains.
 */
import { z } from "zod";

import { STEP_KEYS, targetSchema } from "./definition";
import { urlInDomains } from "./domains";

export const CAPABILITY_VERSION = 1;

/** `orders.list`, `search`, `cart.add_item`: lower case, dot-separated. */
export const CAPABILITY_KEY = /^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*){0,4}$/;

export const CAPABILITY_EFFECTS = ["read", "write", "destructive"] as const;
export type CapabilityEffect = (typeof CAPABILITY_EFFECTS)[number];

export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

/** `{{input.query}}`, `{{prelude.csrf}}`, `{{input.filters.since}}`. */
export const TEMPLATE_PATTERN = /\{\{\s*(input|prelude)\.([A-Za-z0-9_.-]+)\s*\}\}/g;

const jsonSchema = z
  .record(z.string(), z.unknown())
  .refine((s) => JSON.stringify(s).length <= 50_000, "The schema is over 50 KB");

const template = z.string().min(1).max(2_000);
const jsonata = z.string().min(1).max(10_000);
const valueName = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,40}$/, "A short name (letters, digits, _)");

const headerName = z
  .string()
  .regex(/^[A-Za-z0-9-]{1,100}$/, "Not a header name")
  .refine((n) => !["cookie", "host", "content-length"].includes(n.toLowerCase()), {
    message: "Cookie, Host and Content-Length are set automatically",
  });

/** Where a prelude value comes from, in the prelude page's response. */
export const preludeValueSchema = z.discriminatedUnion("from", [
  /** An element's text, or an attribute (`content`, `value`) of the first match. */
  z.strictObject({
    from: z.literal("html"),
    name: valueName,
    selector: z.string().min(1).max(500),
    attribute: z.string().min(1).max(100).optional(),
  }),
  /** A dotted path into a JSON response (`data.csrfToken`). */
  z.strictObject({ from: z.literal("json"), name: valueName, path: z.string().min(1).max(300) }),
  /** A cookie the response (or the session) has. */
  z.strictObject({
    from: z.literal("cookie"),
    name: valueName,
    cookie: z.string().min(1).max(200),
  }),
  /** A response header. */
  z.strictObject({ from: z.literal("header"), name: valueName, header: headerName }),
  /** The first capture group of a regular expression over the body. */
  z.strictObject({
    from: z.literal("regex"),
    name: valueName,
    pattern: z
      .string()
      .min(1)
      .max(500)
      .refine((p) => {
        try {
          return new RegExp(p).exec("") !== undefined;
        } catch {
          return false;
        }
      }, "Not a valid regular expression"),
  }),
]);
export type PreludeValue = z.infer<typeof preludeValueSchema>;

export const httpExecutionSchema = z.strictObject({
  kind: z.literal("http"),
  /** Fetched first (GET); its values are `{{prelude.<name>}}` in the request. */
  prelude: z
    .strictObject({ url: template, values: z.array(preludeValueSchema).min(1).max(5) })
    .optional(),
  request: z.strictObject({
    method: z.enum(HTTP_METHODS),
    /** The origin is literal; templates may fill the path and query. Values are URL-encoded. */
    url: template,
    /** Extra query parameters; an empty value leaves the parameter out. */
    query: z.record(z.string().min(1).max(200), z.string().max(2_000)).optional(),
    headers: z.record(headerName, z.string().max(2_000)).optional(),
    /** JSONata over `{input, prelude}` giving the body. */
    body: jsonata.optional(),
    /** How the body is sent (default json). */
    bodyType: z.enum(["json", "form"]).optional(),
  }),
  response: z.strictObject({
    /** Statuses that count as success (default: any 2xx). */
    status: z.array(z.number().int().min(100).max(599)).min(1).max(10).optional(),
    /** JSONata over `{body, status, headers, input, prelude}` giving the output (default `body`). */
    output: jsonata.optional(),
  }),
  /**
   * More pages: `next` is JSONata over `{body, input, output, page}` giving input changes for the
   * next request (merged into the input), or nothing to stop. Each page's output must be an
   * array; the capability's output is all of them, in order.
   */
  pagination: z
    .strictObject({ next: jsonata, maxPages: z.number().int().min(1).max(50).optional() })
    .optional(),
});
export type HttpExecution = z.infer<typeof httpExecutionSchema>;

/** Browser steps: the sign-in vocabulary without credentials, plus `select` and `extract`. */
export const browserStepSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("goto"), url: template }),
  z.strictObject({
    op: z.literal("click"),
    target: targetSchema,
    optional: z.boolean().optional(),
  }),
  /** Types a value (a template over the input). Never a credential. */
  z.strictObject({ op: z.literal("fill"), target: targetSchema, value: z.string().max(2_000) }),
  /** Picks an option of a `<select>` by value or label. */
  z.strictObject({ op: z.literal("select"), target: targetSchema, value: z.string().max(500) }),
  z.strictObject({
    op: z.literal("press"),
    key: z.enum(STEP_KEYS),
    target: targetSchema.optional(),
  }),
  z.strictObject({
    op: z.literal("waitFor"),
    target: targetSchema.optional(),
    urlIncludes: z.string().min(1).max(300).optional(),
    timeoutMs: z.number().int().min(500).max(60_000).optional(),
  }),
  /**
   * Reads text and attributes by selector, once per `container` match (or once for the page).
   * The result is `extracted.<name>`: an array of `{field: text | null}`.
   */
  z.strictObject({
    op: z.literal("extract"),
    name: valueName,
    container: z.string().min(1).max(500).optional(),
    fields: z
      .array(
        z.strictObject({
          name: valueName,
          /** Inside the container; empty means the container itself. */
          css: z.string().min(1).max(500).optional(),
          /** An attribute instead of the text (`href`, `src`, `datetime`…). Never `value`. */
          attribute: z
            .string()
            .min(1)
            .max(100)
            .refine((a) => a.toLowerCase() !== "value", "Field values are never read")
            .optional(),
        }),
      )
      .min(1)
      .max(30),
    limit: z.number().int().min(1).max(500).optional(),
  }),
]);
export type BrowserStep = z.infer<typeof browserStepSchema>;

export const browserExecutionSchema = z.strictObject({
  kind: z.literal("browser"),
  /** The page the workflow starts on (a template over the input). */
  url: template,
  steps: z.array(browserStepSchema).max(40),
  /** JSONata over `{extracted, input, url}` giving the output. */
  output: jsonata,
});
export type BrowserExecution = z.infer<typeof browserExecutionSchema>;

/** One recorded request and its (redacted) answer, for replaying an `http` capability offline. */
export const fixtureResponseSchema = z.strictObject({
  method: z.string().max(10),
  /** Without query values. */
  url: z.string().max(2_000),
  status: z.number().int(),
  contentType: z.string().max(200).nullable(),
  /** Response headers the mapping may read (no cookies). */
  headers: z.record(z.string(), z.string()).optional(),
  body: z.string().max(200_000),
});
export type FixtureResponse = z.infer<typeof fixtureResponseSchema>;

/** A recorded run: what went in, what came back (redacted), and the output it should give. */
export const fixtureSchema = z.strictObject({
  input: z.record(z.string(), z.unknown()),
  /** `http`: every response, in order (prelude, pages). */
  responses: z.array(fixtureResponseSchema).max(20).optional(),
  /** `browser`: what the extract steps read. */
  extracted: z.record(z.string(), z.unknown()).optional(),
  output: z.unknown(),
  recordedAt: z.string().max(40),
});
export type CapabilityFixture = z.infer<typeof fixtureSchema>;

export const capabilityDefinitionSchema = z
  .strictObject({
    version: z.literal(CAPABILITY_VERSION),
    key: z.string().max(80).regex(CAPABILITY_KEY, "A key like orders.list"),
    name: z.string().min(1).max(120),
    description: z.string().max(1_000).optional(),
    effect: z.enum(CAPABILITY_EFFECTS),
    /** JSON Schema of the input object. */
    input: jsonSchema,
    /** JSON Schema every output is checked against (drift shows up here). */
    output: jsonSchema,
    execution: z.discriminatedUnion("kind", [httpExecutionSchema, browserExecutionSchema]),
    fixtures: z.array(fixtureSchema).max(5).optional(),
    notes: z.string().max(2_000).optional(),
  })
  .superRefine((def, ctx) => {
    if (def.input.type !== undefined && def.input.type !== "object") {
      ctx.addIssue({ code: "custom", path: ["input"], message: "The input must be an object" });
    }
    const ex = def.execution;
    if (ex.kind === "http") {
      if (ex.request.method === "GET" && ex.request.body) {
        ctx.addIssue({
          code: "custom",
          path: ["execution", "request", "body"],
          message: "GET requests have no body",
        });
      }
      if (ex.request.method === "DELETE" && def.effect !== "destructive") {
        ctx.addIssue({
          code: "custom",
          path: ["effect"],
          message: "A DELETE request is destructive",
        });
      }
      for (const [path, url] of templateUrls(def)) {
        if (!literalOrigin(url)) {
          ctx.addIssue({
            code: "custom",
            path,
            message: "Start the URL with a literal https://host/ (templates only after it)",
          });
        }
      }
      const prelude = new Set((ex.prelude?.values ?? []).map((v) => v.name));
      for (const [path, text] of templateTexts(def)) {
        for (const ref of templateRefs(text)) {
          if (ref.kind === "prelude" && !prelude.has(ref.path)) {
            ctx.addIssue({ code: "custom", path, message: `No prelude value "${ref.path}"` });
          }
        }
      }
    } else {
      for (const [path, url] of templateUrls(def)) {
        if (!literalOrigin(url)) {
          ctx.addIssue({
            code: "custom",
            path,
            message: "Start the URL with a literal https://host/ (templates only after it)",
          });
        }
      }
      for (const [path, text] of templateTexts(def)) {
        if (templateRefs(text).some((r) => r.kind === "prelude")) {
          ctx.addIssue({ code: "custom", path, message: "Browser workflows have no prelude" });
        }
      }
      if (!ex.steps.some((s) => s.op === "extract")) {
        ctx.addIssue({
          code: "custom",
          path: ["execution", "steps"],
          message: "Add an extract step: it's what the output reads",
        });
      }
    }
  });
export type CapabilityDefinition = z.infer<typeof capabilityDefinitionSchema>;

export type CapabilityIssue = { path: string; message: string };

export function parseCapability(
  value: unknown,
): { ok: true; definition: CapabilityDefinition } | { ok: false; issues: CapabilityIssue[] } {
  const parsed = capabilityDefinitionSchema.safeParse(value);
  if (parsed.success) return { ok: true, definition: parsed.data };
  return {
    ok: false,
    issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
  };
}

/** The URL templates of a definition, with their paths. */
function templateUrls(def: CapabilityDefinition): [string[], string][] {
  const ex = def.execution;
  if (ex.kind === "http") {
    return [
      [["execution", "request", "url"], ex.request.url],
      ...(ex.prelude
        ? [[["execution", "prelude", "url"], ex.prelude.url] as [string[], string]]
        : []),
    ];
  }
  return [
    [["execution", "url"], ex.url],
    ...ex.steps.flatMap((s, i): [string[], string][] =>
      s.op === "goto" ? [[["execution", "steps", String(i), "url"], s.url]] : [],
    ),
  ];
}

/** Every template string of a definition, with its path. */
function templateTexts(def: CapabilityDefinition): [string[], string][] {
  const ex = def.execution;
  const out = templateUrls(def);
  if (ex.kind === "http") {
    for (const [k, v] of Object.entries(ex.request.query ?? {})) {
      out.push([["execution", "request", "query", k], v]);
    }
    for (const [k, v] of Object.entries(ex.request.headers ?? {})) {
      out.push([["execution", "request", "headers", k], v]);
    }
  } else {
    ex.steps.forEach((s, i) => {
      if (s.op === "fill" || s.op === "select")
        out.push([["execution", "steps", String(i)], s.value]);
    });
  }
  return out;
}

/** The URL with every template replaced, so its origin can be read. */
function literalOrigin(url: string): URL | null {
  const m = /^(https?:\/\/[^/?#]+)(?=[/?#]|$)/i.exec(url);
  if (!m || m[1]!.includes("{{")) return null;
  try {
    return new URL(m[1]!);
  } catch {
    return null;
  }
}

export type TemplateRef = { kind: "input" | "prelude"; path: string };

export function templateRefs(text: string): TemplateRef[] {
  return [...text.matchAll(TEMPLATE_PATTERN)].map((m) => ({
    kind: m[1] as TemplateRef["kind"],
    path: m[2]!,
  }));
}

/** Reads a dotted path (`a.b.0.c`) from a value. */
export function readPath(value: unknown, path: string): unknown {
  let cur: unknown = value;
  for (const part of path.split(".")) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur) && /^\d+$/.test(part)) cur = cur[Number(part)];
    else if (typeof cur === "object") cur = (cur as Record<string, unknown>)[part];
    else return undefined;
  }
  return cur;
}

const asText = (v: unknown): string | null =>
  v === null || v === undefined
    ? null
    : typeof v === "string"
      ? v
      : typeof v === "number" || typeof v === "boolean"
        ? String(v)
        : JSON.stringify(v);

/**
 * Fills a template from `{input, prelude}`. `encode` URL-encodes each value (for URLs). Values
 * that are missing are listed in `missing` and render as an empty string.
 */
export function renderTemplate(
  text: string,
  vars: { input?: unknown; prelude?: Record<string, string> },
  opts: { encode?: boolean } = {},
): { text: string; missing: string[] } {
  const missing: string[] = [];
  const out = text.replace(TEMPLATE_PATTERN, (_m, kind: string, path: string) => {
    const raw = kind === "input" ? readPath(vars.input, path) : vars.prelude?.[path];
    const value = asText(raw);
    if (value === null) {
      missing.push(`${kind}.${path}`);
      return "";
    }
    return opts.encode ? encodeURIComponent(value) : value;
  });
  return { text: out, missing };
}

/**
 * Domain rules that need the site: every URL a capability opens is on the site's domains. The
 * origin of a URL template is literal (checked by the schema), so this holds whatever the input.
 */
export function checkCapabilityDomains(
  def: CapabilityDefinition,
  siteDomains: readonly string[],
): CapabilityIssue[] {
  const issues: CapabilityIssue[] = [];
  for (const [path, url] of templateUrls(def)) {
    const origin = literalOrigin(url);
    if (origin && !urlInDomains(origin.toString(), siteDomains)) {
      issues.push({
        path: path.join("."),
        message: `${origin.hostname} isn't on the site's domains (${siteDomains.join(", ")})`,
      });
    }
  }
  return issues;
}

/** True when the request is a GraphQL query (a read), judging by a recorded body. */
export function isGraphqlQuery(body: string | null | undefined): boolean {
  if (!body) return false;
  try {
    const parsed = JSON.parse(body) as { query?: unknown };
    return typeof parsed.query === "string" && /^\s*(query\b|\{)/.test(parsed.query);
  } catch {
    return false;
  }
}

/**
 * The least effect a request can have: GET (and GraphQL queries) read, DELETE destroys, every
 * other method writes. Drafts from detection or AI never claim less than this.
 */
export function effectFloor(def: CapabilityDefinition): CapabilityEffect {
  const ex = def.execution;
  if (ex.kind === "browser") {
    // A workflow that clicks may submit something; only reading workflows are reads.
    return ex.steps.some((s) => s.op === "click" || s.op === "press" || s.op === "select")
      ? "write"
      : "read";
  }
  if (ex.request.method === "GET") return "read";
  if (ex.request.method === "DELETE") return "destructive";
  if (ex.request.body && /"query"\s*:\s*"\s*(query\b|\{)/.test(ex.request.body)) return "read";
  return "write";
}

const EFFECT_RANK: Record<CapabilityEffect, number> = { read: 0, write: 1, destructive: 2 };

/** Raises a definition's effect to at least `floor`. */
export function atLeastEffect(effect: CapabilityEffect, floor: CapabilityEffect): CapabilityEffect {
  return EFFECT_RANK[effect] >= EFFECT_RANK[floor] ? effect : floor;
}

/** `site:<provider>:<key>`: the action id a capability is exposed as. */
export function capabilityActionId(provider: string, key: string): string {
  return `site:${provider}:${key}`;
}

/** Fills top-level defaults from the input schema (recorded values in detected drafts). */
export function withInputDefaults(
  schema: Record<string, unknown>,
  input: unknown,
): Record<string, unknown> {
  const base =
    input && typeof input === "object" && !Array.isArray(input)
      ? { ...(input as Record<string, unknown>) }
      : {};
  const props = (schema.properties ?? {}) as Record<string, { default?: unknown }>;
  for (const [k, p] of Object.entries(props)) {
    if (base[k] === undefined && p && typeof p === "object" && p.default !== undefined) {
      base[k] = p.default;
    }
  }
  return base;
}

/** Steps that need bridge protocol 2. */
export function needsProtocol2(def: CapabilityDefinition): boolean {
  return def.execution.kind === "browser";
}

/** A short label for a browser step. */
export function describeBrowserStep(step: BrowserStep): string {
  switch (step.op) {
    case "goto":
      return `Open ${step.url}`;
    case "click":
      return `Click ${JSON.stringify(step.target)}${step.optional ? " (if there)" : ""}`;
    case "fill":
      return `Fill ${JSON.stringify(step.target)}`;
    case "select":
      return `Choose ${JSON.stringify(step.value)} in ${JSON.stringify(step.target)}`;
    case "press":
      return `Press ${step.key}`;
    case "waitFor":
      return `Wait for ${step.target ? JSON.stringify(step.target) : `a URL with "${step.urlIncludes}"`}`;
    case "extract":
      return `Read ${step.name} (${step.fields.map((f) => f.name).join(", ")})`;
  }
}
