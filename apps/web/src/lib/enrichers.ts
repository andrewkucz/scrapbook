/**
 * Pure helpers for enrichers (ADR 0024): the config editor, presets → account credentials,
 * and the review step on a record.
 */
import {
  type Enricher,
  type SecurityScheme,
  type enrichPresetSchema,
  httpEnricherConfigSchema,
  scrapeloomEnricherConfigSchema,
  siteEnricherConfigSchema,
} from "@scrapbook/contract";
import type { FieldDef } from "@scrapbook/fields/defs";
import type { z } from "zod";

type Preset = z.infer<typeof enrichPresetSchema>;
type Kind = Enricher["kind"];

export const PROVIDER_PATTERN = /^[a-z][a-z0-9_-]*$/;

/** Why a provider key isn't accepted, or null. */
export function providerProblem(provider: string): string | null {
  if (!provider) return null;
  return PROVIDER_PATTERN.test(provider)
    ? null
    : "Lowercase letters, digits, - and _, starting with a letter.";
}

/** A starting config for a custom enricher of `kind`. */
export function configTemplate(kind: Kind): Record<string, unknown> {
  if (kind === "site") {
    return {
      search: {
        capability: "items.search",
        input: '{"query": query}',
        results: "$",
        candidate: '{"id": id, "title": title, "url": url}',
      },
    };
  }
  return kind === "http"
    ? {
        search: {
          method: "GET",
          url: "https://api.example.com/search?q={query}",
          results: "results",
          candidate: '{"id": id, "title": name, "subtitle": "", "image": image, "url": url}',
        },
        lookup: { method: "GET", url: "https://api.example.com/items/{id}" },
        linkTemplate: "https://example.com/items/{id}",
      }
    : { definition: "page-metadata" };
}

export function stringifyConfig(config: Record<string, unknown>): string {
  return JSON.stringify(config, null, 2);
}

export type ConfigParse =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; error: string };

/** Parses and checks the config JSON against the kind's schema, as the API will. */
export function parseConfig(kind: Kind, text: string): ConfigParse {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: `Not valid JSON: ${(e as Error).message}` };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "The config must be a JSON object." };
  }
  const schema =
    kind === "http"
      ? httpEnricherConfigSchema
      : kind === "site"
        ? siteEnricherConfigSchema
        : scrapeloomEnricherConfigSchema;
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const where = issue.path.join(".");
    return { ok: false, error: where ? `${where}: ${issue.message}` : issue.message };
  }
  if (kind === "http") {
    const c = parsed.data as z.infer<typeof httpEnricherConfigSchema>;
    if (!c.search && !c.lookup) {
      return { ok: false, error: "An HTTP lookup needs a search, a fetch by id, or both." };
    }
  }
  if (kind === "site") {
    const c = parsed.data as z.infer<typeof siteEnricherConfigSchema>;
    if (!c.search && !c.lookup) {
      return { ok: false, error: "A website lookup needs a search, a lookup by id, or both." };
    }
  }
  return { ok: true, value: value as Record<string, unknown> };
}

/**
 * The security scheme a preset's key uses, so the account dialog offers exactly that (e.g. an
 * API key header with a fixed name, or a bearer token). Null when no key is needed.
 */
export function presetSchemes(
  name: string,
  credential: Preset["credential"] | undefined,
): SecurityScheme[] {
  if (!credential) return [];
  if (credential.type === "apiKey") {
    return [
      {
        name,
        credential: { type: "apiKey", in: "header", name: credential.name ?? "x-api-key" },
      },
    ];
  }
  return [{ name, credential: { type: "bearer" } }];
}

// ---------- On a record ----------

/** The id stored in an external ref value, or null. */
export function refId(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const id = (value as { id?: unknown }).id;
  return typeof id === "string" && id ? id : null;
}

/**
 * Whether "Refresh" can work without a search: an HTTP enricher with a lookup and a stored ref
 * id, or a ScrapeLoom enricher whose record has a URL to read.
 */
export function canRefresh(
  enricher: Pick<Enricher, "kind" | "config" | "refField">,
  data: Record<string, unknown>,
  fields: FieldDef[],
): boolean {
  if (enricher.kind === "scrapeloom") {
    const urlField = (enricher.config as { urlField?: unknown }).urlField;
    const candidates =
      typeof urlField === "string" && urlField
        ? fields.filter((f) => f.key === urlField)
        : fields.filter((f) => f.kind === "url");
    return candidates.some((f) => {
      const v = data[f.key];
      return typeof v === "string" && /^https?:\/\//.test(v);
    });
  }
  if (!enricher.refField || !enricher.config.lookup) return false;
  return refId(data[enricher.refField]) !== null;
}

/** The fields ticked by default in the review: the server's `apply`. */
export function defaultSelection(changes: { field: string; apply: boolean }[]): Set<string> {
  return new Set(changes.filter((c) => c.apply).map((c) => c.field));
}

/** A field value in one line, for the change table. */
export function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(formatValue).join(", ");
  if (typeof value === "object") {
    const v = value as Record<string, unknown>;
    if (typeof v.provider === "string" && "id" in v) return `${v.provider}: ${String(v.id)}`;
    if (typeof v.lat === "number" && typeof v.lng === "number") {
      return typeof v.label === "string" && v.label ? v.label : `${v.lat}, ${v.lng}`;
    }
  }
  return JSON.stringify(value);
}

/** Whether a string looks like an image URL we can show (http(s) or data:image). */
export function isImageSrc(value: string | null | undefined): value is string {
  return !!value && /^(https?:\/\/|data:image\/)/.test(value);
}
