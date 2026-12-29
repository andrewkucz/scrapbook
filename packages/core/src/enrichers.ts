/**
 * Enrichers (ADR 0024): fill a record's fields from an outside source. Two kinds, both data:
 * - `http`: search an API with a query built from the record, pick a result, optionally
 *   look it up by id, and map the payload to fields;
 * - `scrapeloom`: run a ScrapeLoom library definition on the record's URL;
 * - `site`: run a linked website's read capabilities in Scrape Weaver (ADR 0038).
 * The pick is stored in an externalRef field so the record can be refreshed later. By
 * default only empty fields are filled; nothing is written without a preview step's choice.
 */
import {
  type Credential,
  type HttpRequest,
  MappingError,
  applyCredential,
  compileMapping,
  credentialRefusal,
  evaluateMapping,
  fetchFor,
} from "@scrapbook/connectors";
import type { EnrichCandidate, Enricher, EnricherAuto, RecordItem } from "@scrapbook/contract";
import {
  enricherAutoSchema,
  httpEnricherConfigSchema,
  scrapeloomEnricherConfigSchema,
  siteEnricherConfigSchema,
} from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import { type FieldDef, isEmptyValue } from "@scrapbook/fields";
import { type FetchFn, runUrlDefinition, urlDefinitions } from "@scrapbook/signals";
import { desc, eq } from "drizzle-orm";
import type { z } from "zod";

import { AccountCredentialResolver } from "./accounts";
import { NotFoundError, ValidationError } from "./errors";
import { recordContext } from "./exporters";
import { coerceImported, sameValue } from "./importers";
import { getRecord, updateRecord } from "./records";
import type { WorkspaceScope } from "./scope";
import type { SecretBox } from "./secrets";
import { checkReadCapabilities, runSiteCapability } from "./sites";
import type { WeaverServer } from "./weaver";
import presets from "./seeds/enricher-presets.json" with { type: "json" };

export const ENRICHER_PRESETS = presets as {
  key: string;
  name: string;
  description: string;
  provider: string;
  kind: "http" | "scrapeloom";
  config: Record<string, unknown>;
  query: string | null;
  mapping: string;
  credential: { type: "apiKey" | "bearer"; name?: string; help: string } | null;
}[];

export function enricherPresets() {
  return { presets: ENRICHER_PRESETS, definitions: urlDefinitions() };
}

export type EnrichDeps = {
  box: SecretBox;
  fetch?: FetchFn;
  /** Website enrichers, and accounts that are Scrape Weaver connections. */
  weaver?: WeaverServer | null;
};

type EnricherRow = typeof schema.enrichers.$inferSelect;
type HttpConfig = z.output<typeof httpEnricherConfigSchema>;
type ScrapeLoomConfig = z.output<typeof scrapeloomEnricherConfigSchema>;
type SiteConfig = z.output<typeof siteEnricherConfigSchema>;

// ---------- CRUD ----------

async function toEnrichers(scope: WorkspaceScope, rows: EnricherRow[]): Promise<Enricher[]> {
  const types = await scope.findMany(schema.typeDefs);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    provider: r.provider,
    kind: r.kind as Enricher["kind"],
    config: r.config,
    typeId: r.typeId,
    typeName: types.find((t) => t.id === r.typeId)?.name ?? null,
    refField: r.refField,
    query: r.query,
    mapping: r.mapping,
    accountId: r.accountId,
    overwrite: r.overwrite,
    auto: enricherAutoSchema.catch("off").parse(r.auto),
    updatedAt: r.updatedAt.toISOString(),
  }));
}

export async function listEnrichers(
  scope: WorkspaceScope,
  filter: { typeId?: string } = {},
): Promise<Enricher[]> {
  const rows = await scope.findMany(schema.enrichers, {
    where: filter.typeId ? eq(schema.enrichers.typeId, filter.typeId) : undefined,
    orderBy: desc(schema.enrichers.createdAt),
  });
  return toEnrichers(scope, rows);
}

async function requireEnricher(scope: WorkspaceScope, id: string): Promise<EnricherRow> {
  const row = await scope.findById(schema.enrichers, id);
  if (!row) throw new NotFoundError("Enricher not found");
  return row;
}

export async function getEnricher(scope: WorkspaceScope, id: string): Promise<Enricher> {
  const [e] = await toEnrichers(scope, [await requireEnricher(scope, id)]);
  return e!;
}

type EnricherInput = {
  name: string;
  provider: string;
  kind: "http" | "scrapeloom" | "site";
  config: Record<string, unknown>;
  typeId: string;
  refField?: string | null;
  query?: string | null;
  mapping: string;
  accountId?: string | null;
  overwrite?: boolean;
  auto?: EnricherAuto;
};

function compileOrThrow(expr: string, field: string) {
  try {
    compileMapping(expr);
  } catch (e) {
    const message = (e as MappingError).message;
    throw new ValidationError(`${field} isn't valid JSONata: ${message}`, [{ field, message }]);
  }
}

async function checkInput(
  scope: WorkspaceScope,
  input: EnricherInput,
  weaver: WeaverServer | null | undefined,
) {
  const type = await scope.findById(schema.typeDefs, input.typeId);
  if (!type)
    throw new ValidationError("Type not found", [{ field: "typeId", message: "Not found" }]);
  const fields = type.fields as FieldDef[];
  let config: Record<string, unknown>;
  if (input.kind === "http") {
    const parsed = httpEnricherConfigSchema.safeParse(input.config);
    if (!parsed.success) throw new ValidationError(`Invalid config: ${parsed.error.message}`);
    if (!parsed.data.search && !parsed.data.lookup) {
      throw new ValidationError("An HTTP enricher needs a search, a lookup, or both");
    }
    if (parsed.data.search) {
      compileOrThrow(parsed.data.search.results, "search.results");
      compileOrThrow(parsed.data.search.candidate, "search.candidate");
      if (parsed.data.search.body) compileOrThrow(parsed.data.search.body, "search.body");
    }
    if (parsed.data.lookup?.result) compileOrThrow(parsed.data.lookup.result, "lookup.result");
    if (parsed.data.lookup?.body) compileOrThrow(parsed.data.lookup.body, "lookup.body");
    config = parsed.data;
  } else if (input.kind === "site") {
    config = await checkSiteConfig(scope, input, weaver);
  } else {
    const parsed = scrapeloomEnricherConfigSchema.safeParse(input.config);
    if (!parsed.success) throw new ValidationError(`Invalid config: ${parsed.error.message}`);
    if (!urlDefinitions().some((d) => d.name === parsed.data.definition)) {
      throw new ValidationError(`"${parsed.data.definition}" isn't a ScrapeLoom URL definition`);
    }
    if (parsed.data.urlField && !fields.some((f) => f.key === parsed.data.urlField)) {
      throw new ValidationError(`No field "${parsed.data.urlField}" on this type`);
    }
    config = parsed.data;
  }
  if (input.refField) {
    const f = fields.find((x) => x.key === input.refField);
    if (f?.kind !== "externalRef") {
      throw new ValidationError(`"${input.refField}" isn't an external ref field of this type`, [
        { field: "refField", message: "Pick an external ref field" },
      ]);
    }
  }
  if (input.query) compileOrThrow(input.query, "query");
  compileOrThrow(input.mapping, "mapping");
  if (input.accountId) {
    const account = await scope.findById(schema.accounts, input.accountId);
    if (!account) throw new ValidationError("Account not found");
    if (account.provider !== input.provider) {
      throw new ValidationError(`Account "${account.label}" is for ${account.provider}`);
    }
  }
  return config;
}

/** A website enricher (ADR 0038) runs a linked site's active read capabilities. */
async function checkSiteConfig(
  scope: WorkspaceScope,
  input: EnricherInput,
  weaver: WeaverServer | null | undefined,
) {
  const parsed = siteEnricherConfigSchema.safeParse(input.config);
  if (!parsed.success) throw new ValidationError(`Invalid config: ${parsed.error.message}`);
  const config = parsed.data;
  if (!config.search && !config.lookup) {
    throw new ValidationError("A website enricher needs a search, a lookup, or both");
  }
  const calls = (["search", "lookup"] as const).flatMap((step) => {
    const call = config[step];
    return call ? [{ key: call.capability, field: `${step}.capability`, use: "enrichers" }] : [];
  });
  await checkReadCapabilities(scope, weaver, input.provider, calls);
  for (const step of ["search", "lookup"] as const) {
    const call = config[step];
    if (call) compileOrThrow(call.input, `${step}.input`);
  }
  if (config.search) {
    compileOrThrow(config.search.results, "search.results");
    compileOrThrow(config.search.candidate, "search.candidate");
  }
  if (config.lookup?.result) compileOrThrow(config.lookup.result, "lookup.result");
  return config;
}

/** Runs one of a site enricher's capabilities with the enricher's account. */
async function runSiteCall(
  scope: WorkspaceScope,
  row: EnricherRow,
  call: { capability: string; input: string },
  vars: Record<string, unknown>,
  deps: EnrichDeps,
): Promise<unknown> {
  const input = await evaluateMapping(call.input, vars).catch((e: Error) => {
    throw new ValidationError(`The ${call.capability} input mapping failed: ${e.message}`);
  });
  return runSiteCapability(
    scope,
    {
      provider: row.provider,
      key: call.capability,
      accountId: row.accountId,
      input,
      effects: ["read"],
    },
    deps,
  );
}

const values = (input: EnricherInput, config: Record<string, unknown>) => ({
  name: input.name.trim(),
  provider: input.provider,
  kind: input.kind,
  config,
  typeId: input.typeId,
  refField: input.refField || null,
  query: input.query?.trim() || null,
  mapping: input.mapping,
  accountId: input.accountId || null,
  overwrite: input.overwrite ?? false,
  auto: input.auto ?? "off",
});

export async function createEnricher(
  scope: WorkspaceScope,
  input: EnricherInput,
  deps: { weaver?: WeaverServer | null } = {},
): Promise<Enricher> {
  const config = await checkInput(scope, input, deps.weaver);
  const row = await scope.insert(schema.enrichers, values(input, config));
  return getEnricher(scope, row.id);
}

export async function updateEnricher(
  scope: WorkspaceScope,
  id: string,
  input: EnricherInput,
  deps: { weaver?: WeaverServer | null } = {},
): Promise<Enricher> {
  await requireEnricher(scope, id);
  const config = await checkInput(scope, input, deps.weaver);
  await scope.update(schema.enrichers, id, { ...values(input, config), updatedAt: new Date() });
  return getEnricher(scope, id);
}

export async function deleteEnricher(scope: WorkspaceScope, id: string): Promise<boolean> {
  if (!(await scope.delete(schema.enrichers, id))) throw new NotFoundError("Enricher not found");
  return true;
}

// ---------- HTTP ----------

const fill = (template: string, vars: { query?: string; id?: string }) =>
  template
    .replaceAll("{query}", encodeURIComponent(vars.query ?? ""))
    .replaceAll("{id}", (vars.id ?? "").split("/").map(encodeURIComponent).join("/"));

async function credentialFor(
  scope: WorkspaceScope,
  row: EnricherRow,
  deps: EnrichDeps,
): Promise<Credential> {
  if (!row.accountId) return { type: "none" };
  return new AccountCredentialResolver(scope, deps.box, deps.weaver).resolve({
    workspaceId: scope.workspaceId,
    provider: row.provider,
    accountId: row.accountId,
  });
}

async function fetchJson(
  req: { method: "GET" | "POST"; url: string; headers?: Record<string, string>; body?: string },
  vars: { query?: string; id?: string },
  credential: Credential,
  fetchFn: FetchFn,
): Promise<unknown> {
  const request: HttpRequest = {
    method: req.method,
    url: fill(req.url, vars),
    headers: new Headers({ accept: "application/json", ...req.headers }),
    body: null,
  };
  if (req.body) {
    request.body = JSON.stringify(await evaluateMapping(req.body, vars));
    request.headers.set("content-type", "application/json");
  }
  // A website login only goes to its own domains, through Scrape Weaver's proxy (ADR 0038).
  const refused = credentialRefusal(credential, request.url);
  if (refused) throw new ValidationError(refused);
  applyCredential(credential, request);
  const res = await fetchFor(credential, fetchFn)(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new ValidationError(
      `${new URL(request.url).host} answered ${res.status}: ${text.slice(0, 200)}`,
    );
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ValidationError(`${new URL(request.url).host} didn't return JSON`);
  }
}

function toCandidate(value: unknown, raw: unknown): EnrichCandidate | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (v.id === undefined || v.id === null || v.id === "") return null;
  const str = (x: unknown) =>
    typeof x === "string" ? x : typeof x === "number" ? String(x) : null;
  return {
    id: str(v.id) ?? JSON.stringify(v.id),
    title: str(v.title),
    subtitle: str(v.subtitle),
    image: str(v.image),
    url: str(v.url),
    raw,
  };
}

// ---------- Search, preview, apply ----------

type Loaded = {
  row: EnricherRow;
  record: RecordItem;
  fields: FieldDef[];
  ctx: ReturnType<typeof recordContext>;
};

async function load(scope: WorkspaceScope, id: string, recordId: string): Promise<Loaded> {
  const row = await requireEnricher(scope, id);
  const record = await getRecord(scope, recordId);
  if (record.typeId !== row.typeId) {
    throw new ValidationError("This enricher is for a different type");
  }
  const type = await scope.findById(schema.typeDefs, row.typeId);
  const [ws] = await scope.db
    .select({ key: schema.workspaces.key, name: schema.workspaces.name })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, scope.workspaceId));
  const ctx = recordContext(
    record,
    type ? { id: type.id, key: type.key, name: type.name } : null,
    ws!,
  );
  return { row, record, fields: (type?.fields ?? []) as FieldDef[], ctx };
}

function recordUrl(l: Loaded, urlField?: string): string {
  const field = urlField
    ? l.fields.find((f) => f.key === urlField)
    : l.fields.find((f) => f.kind === "url" && typeof l.record.data[f.key] === "string");
  const url = field ? l.record.data[field.key] : null;
  if (typeof url !== "string" || !/^https?:\/\//.test(url)) {
    throw new ValidationError("This record has no URL to read");
  }
  return url;
}

export async function searchEnrichment(
  scope: WorkspaceScope,
  input: { id: string; recordId: string; query?: string | null },
  deps: EnrichDeps,
): Promise<{ query: string | null; candidates: EnrichCandidate[] }> {
  const l = await load(scope, input.id, input.recordId);
  const fetchFn = deps.fetch ?? (globalThis.fetch as FetchFn);
  if (l.row.kind === "scrapeloom") {
    const config = l.row.config as ScrapeLoomConfig;
    const url = recordUrl(l, config.urlField);
    const output = await runUrlDefinition(config.definition, url, { fetch: fetchFn }).catch(
      (e: Error) => {
        throw new ValidationError(e.message);
      },
    );
    const o = (output ?? {}) as Record<string, unknown>;
    return {
      query: url,
      candidates: [
        {
          id: url,
          title: typeof o.title === "string" ? o.title : url,
          subtitle: typeof o.siteName === "string" ? o.siteName : null,
          image: typeof o.image === "string" ? o.image : null,
          url,
          raw: output,
        },
      ],
    };
  }
  const config = l.row.config as HttpConfig | SiteConfig;
  if (!config.search) {
    // Lookup-only: the stored ref is the only candidate.
    const ref = l.row.refField ? l.record.data[l.row.refField] : null;
    const id = ref && typeof ref === "object" ? (ref as { id?: unknown }).id : null;
    if (typeof id !== "string")
      throw new ValidationError("This enricher can only refresh records with a stored id");
    return {
      query: null,
      candidates: [
        { id, title: l.record.title, subtitle: null, image: null, url: null, raw: null },
      ],
    };
  }
  const queryValue =
    input.query?.trim() ||
    (await evaluateMapping(l.row.query ?? "record.title", l.ctx).catch(() => null));
  const query =
    typeof queryValue === "string" || typeof queryValue === "number" ? String(queryValue) : "";
  if (!query.trim()) throw new ValidationError("Nothing to search for; type a query");
  const response =
    l.row.kind === "site"
      ? await runSiteCall(
          scope,
          l.row,
          (config as SiteConfig).search!,
          { query, record: l.ctx.record },
          deps,
        )
      : await fetchJson(
          (config as HttpConfig).search!,
          { query },
          await credentialFor(scope, l.row, deps),
          fetchFn,
        );
  const results = await evaluateMapping(config.search.results, response);
  const list = Array.isArray(results) ? results : results == null ? [] : [results];
  const candidates: EnrichCandidate[] = [];
  for (const item of list.slice(0, 20)) {
    const c = toCandidate(await evaluateMapping(config.search.candidate, item), item);
    if (c) candidates.push(c);
  }
  return { query, candidates };
}

async function payloadFor(
  scope: WorkspaceScope,
  row: EnricherRow,
  candidate: EnrichCandidate,
  deps: EnrichDeps,
): Promise<unknown> {
  if (row.kind === "site") {
    const lookup = (row.config as SiteConfig).lookup;
    if (!lookup) return candidate.raw;
    const response = await runSiteCall(scope, row, lookup, { id: candidate.id, candidate }, deps);
    return lookup.result ? evaluateMapping(lookup.result, response) : response;
  }
  if (row.kind !== "http") return candidate.raw;
  const config = row.config as HttpConfig;
  if (!config.lookup) return candidate.raw;
  const fetchFn = deps.fetch ?? (globalThis.fetch as FetchFn);
  const credential = await credentialFor(scope, row, deps);
  const response = await fetchJson(config.lookup, { id: candidate.id }, credential, fetchFn);
  return config.lookup.result ? evaluateMapping(config.lookup.result, response) : response;
}

type Change = { field: string; name: string; from: unknown; to: unknown; apply: boolean };

async function changesFor(
  l: Loaded,
  candidate: EnrichCandidate,
  payload: unknown,
): Promise<{ changes: Change[]; errors: string[] }> {
  const errors: string[] = [];
  let mapped: unknown = {};
  try {
    mapped = await evaluateMapping(l.row.mapping, { payload, candidate, record: l.ctx.record });
  } catch (e) {
    errors.push((e as Error).message);
  }
  if (!mapped || typeof mapped !== "object" || Array.isArray(mapped)) {
    errors.push("The mapping must produce an object");
    mapped = {};
  }
  const byKey = new Map(l.fields.map((f) => [f.key, f]));
  const raw = Object.fromEntries(
    Object.entries(mapped as Record<string, unknown>).filter(([k]) => {
      const f = byKey.get(k);
      return f && f.kind !== "relation" && k !== l.row.refField;
    }),
  );
  const data = coerceImported(l.fields, raw);
  if (l.row.refField && (l.row.kind === "http" || l.row.kind === "site")) {
    const template = (l.row.config as HttpConfig | SiteConfig).linkTemplate;
    data[l.row.refField] = {
      provider: l.row.provider,
      id: candidate.id,
      ...(template
        ? { url: template.replaceAll("{id}", candidate.id) }
        : candidate.url
          ? { url: candidate.url }
          : {}),
    };
  }
  const changes: Change[] = [];
  for (const [key, to] of Object.entries(data)) {
    const from = l.record.data[key];
    if (sameValue(from, to)) continue;
    const isRef = key === l.row.refField;
    changes.push({
      field: key,
      name: byKey.get(key)?.name ?? key,
      from: from ?? null,
      to,
      apply: isRef || l.row.overwrite || isEmptyValue(from),
    });
  }
  return { changes, errors };
}

export async function previewEnrichment(
  scope: WorkspaceScope,
  input: { id: string; recordId: string; candidate: EnrichCandidate },
  deps: EnrichDeps,
) {
  const l = await load(scope, input.id, input.recordId);
  const payload = await payloadFor(scope, l.row, input.candidate, deps);
  const { changes, errors } = await changesFor(l, input.candidate, payload);
  return { payload, changes, errors };
}

export async function applyEnrichment(
  scope: WorkspaceScope,
  input: { id: string; recordId: string; candidate: EnrichCandidate; fields?: string[] },
  deps: EnrichDeps,
): Promise<{ before: RecordItem; after: RecordItem; changed: string[] }> {
  const l = await load(scope, input.id, input.recordId);
  const payload = await payloadFor(scope, l.row, input.candidate, deps);
  const { changes, errors } = await changesFor(l, input.candidate, payload);
  if (errors.length && !changes.length) throw new ValidationError(errors[0]!);
  const chosen = input.fields
    ? changes.filter((c) => input.fields!.includes(c.field))
    : changes.filter((c) => c.apply);
  if (!chosen.length) return { before: l.record, after: l.record, changed: [] };
  const after = await updateRecord(
    scope,
    l.record.id,
    Object.fromEntries(chosen.map((c) => [c.field, c.to])),
  );
  return { before: l.record, after, changed: chosen.map((c) => c.field) };
}

/** Looks the stored ref up again (HTTP with a lookup) or re-reads the URL (ScrapeLoom). */
export async function refreshEnrichment(
  scope: WorkspaceScope,
  input: { id: string; recordId: string },
  deps: EnrichDeps,
) {
  const l = await load(scope, input.id, input.recordId);
  let candidate: EnrichCandidate;
  if (l.row.kind === "scrapeloom") {
    candidate = (await searchEnrichment(scope, input, deps)).candidates[0]!;
  } else {
    if (!(l.row.config as HttpConfig | SiteConfig).lookup) {
      throw new ValidationError("This enricher has no lookup step; search again instead");
    }
    const ref = l.row.refField ? l.record.data[l.row.refField] : null;
    const id = ref && typeof ref === "object" ? (ref as { id?: unknown }).id : null;
    if (typeof id !== "string") throw new ValidationError("This record has no stored id yet");
    candidate = { id, title: null, subtitle: null, image: null, url: null, raw: null };
  }
  return applyEnrichment(scope, { ...input, candidate }, deps);
}
