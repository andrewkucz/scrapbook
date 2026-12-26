/**
 * The AI proposer for site capabilities (ADR 0035, under the limits of 0034): one tool-less call
 * with a strict schema, logged in `ai_calls` (purpose `site-capability`). It drafts capabilities
 * from a recorded task, or repairs a version that drifted. What it returns is data: each draft
 * is validated (schema, domains, fixtures), raised to the effect its request implies, and saved
 * as a draft that only a test can make active.
 *
 * The model sees the person's actions as targets, requests as method, URL and header names, and
 * bodies as shapes with a few shortened sample values (secret-looking keys never show one). It
 * never sees cookies, header values, session state or credentials.
 */
import type { SiteCapabilityVersion } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import {
  type CapabilityDefinition,
  CAPABILITY_VERSION,
  atLeastEffect,
  effectFloor,
  parseCapability,
} from "@scrapbook/sites/capability";
import {
  type Candidate,
  type Capture,
  detectCandidates,
  exchangeForModel,
  shapeOf,
} from "@scrapbook/sites/capture";
import { stripUrl } from "@scrapbook/sites/outline";
import type { FetchFn } from "@scrapbook/signals";
import { desc, eq } from "drizzle-orm";

import type { LlmConfig } from "./classifier";
import { NotFoundError, ValidationError } from "./errors";
import type { WorkspaceScope } from "./scope";
import { saveCapabilityVersion } from "./site-capabilities";
import { requireSite, siteConfigOf } from "./site-sessions";

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Why the proposer can't run here, or null when it can. */
export async function capabilityAiUnavailable(
  scope: WorkspaceScope,
  llm: LlmConfig | null | undefined,
): Promise<string | null> {
  if (!llm) return "AI isn't configured on the server (OPENROUTER_API_KEY), so there's no AI draft";
  const [ws] = await scope.db
    .select({ settings: schema.workspaces.settings })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, scope.workspaceId));
  if (ws?.settings.aiEnabled === false)
    return "AI is off for this workspace, so there's no AI draft";
  return null;
}

const SYSTEM = `You write capability definitions for a website integration hub. A capability is one operation on a site the owner is signed in to, as JSON data (never code). The hub runs it with the owner's session.

Definition (JSON):
{
  "version": 1,
  "key": "orders.list",            // lower case, dot-separated, stable
  "name": "List orders", "description": "…",
  "effect": "read" | "write" | "destructive",   // GET and GraphQL queries read; DELETE is destructive; other methods write
  "input": JSON Schema (type object) of what a caller passes, e.g. {"type":"object","properties":{"page":{"type":"integer","default":1}}},
  "output": JSON Schema the output always matches; be loose (types, few required keys) so it holds for every answer,
  "execution": one of
    {"kind":"http",
     "request": {"method":"GET|POST|PUT|PATCH|DELETE","url":"https://host/path/{{input.id}}","query":{"q":"{{input.query}}"},"headers":{"x-requested-with":"XMLHttpRequest"},"body":"<JSONata over {input, prelude}>","bodyType":"json|form"},
     "prelude": {"url":"https://host/page","values":[{"from":"html","name":"csrf","selector":"meta[name=csrf-token]","attribute":"content"}]},   // optional; from: html|json(path)|cookie|header|regex
     "response": {"status":[200],"output":"<JSONata over {body, status, headers, input, prelude}>"},
     "pagination": {"next":"<JSONata over {body,input,output,page} giving input changes, or nothing to stop>","maxPages":5}}   // optional; each page's output must be an array
    {"kind":"browser","url":"https://host/page","steps":[...],"output":"<JSONata over {extracted, input, url}>"}
       steps: {"op":"goto","url"}, {"op":"click","target"}, {"op":"fill","target","value":"{{input.q}}"}, {"op":"select","target","value"}, {"op":"press","key":"Enter"}, {"op":"waitFor","target"}, {"op":"extract","name":"rows","container":"css for each item","fields":[{"name":"title","css":"h2"},{"name":"link","css":"a","attribute":"href"}]}
       targets: {"css":"…"} | {"role":"button","name":"…"} | {"label":"…"} | {"placeholder":"…"} | {"text":"…"}
}

Rules:
- Only use requests and pages that appear in the evidence. URLs start with a literal https://host on the site's domains; templates ({{input.x}}, {{prelude.y}}) only fill the path, query, headers and fill values.
- Prefer "http" when the task's data came from a JSON (or GraphQL) request. Use "browser" only when the data is in server-rendered HTML and no request carries it.
- Never put cookies, tokens, passwords or header values in a definition: the session supplies them. If a request needed a CSRF header, take it from a prelude (a meta tag, a cookie, a JSON field).
- Inputs are what would change between runs (a search term, an id, a page). Keep defaults only when the evidence shows a full value.
- Map the output to what the task was after (e.g. the list of items), not the whole envelope.
- why: one sentence per capability on what it does and what you assumed.`;

const RESPONSE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["capabilities", "reason"],
  properties: {
    capabilities: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["definition_json", "why"],
        properties: {
          definition_json: {
            type: "string",
            description: "The capability definition as a JSON string",
          },
          why: { type: "string" },
        },
      },
    },
    reason: { type: "string" },
  },
};

type ChatResponse = {
  choices?: { message?: { content?: string | null } }[];
  usage?: Record<string, unknown>;
  error?: { message?: string };
};

type Proposal = { capabilities: { definition_json: string; why: string }[]; reason: string };

async function callModel(
  scope: WorkspaceScope,
  llm: LlmConfig,
  prompt: string,
): Promise<{ proposal: Proposal | null; error: string | null; aiCallId: string }> {
  const body = {
    model: llm.model,
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: prompt },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { name: "site_capabilities", strict: true, schema: RESPONSE_SCHEMA },
    },
    reasoning: { effort: "medium" },
    provider: { require_parameters: true },
  };
  const started = Date.now();
  const fetchFn = llm.fetch ?? (globalThis.fetch as FetchFn);
  let response: unknown = null;
  let usage: unknown = null;
  let error: string | null = null;
  let proposal: Proposal | null = null;
  try {
    const res = await fetchFn(`${llm.baseUrl ?? "https://openrouter.ai/api/v1"}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${llm.apiKey}`,
        "content-type": "application/json",
        "x-title": "Scrapbook",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(llm.timeoutMs ?? 120_000),
    });
    const json = (await res.json().catch(() => null)) as ChatResponse | null;
    response = json;
    usage = json?.usage ?? null;
    if (!res.ok || !json) {
      error = `The model API answered ${res.status}: ${json?.error?.message ?? res.statusText}`;
    } else {
      const content = json.choices?.[0]?.message?.content ?? "";
      proposal = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, "")) as Proposal;
      if (!Array.isArray(proposal.capabilities)) throw new Error("No capabilities in the answer");
    }
  } catch (e) {
    error = `The model API call failed: ${errorText(e)}`;
    proposal = null;
  }
  const call = await scope.insert(schema.aiCalls, {
    purpose: "site-capability",
    model: llm.model,
    request: body,
    response,
    error,
    durationMs: Date.now() - started,
    usage,
  });
  return { proposal, error, aiCallId: call.id };
}

/**
 * Turns one proposed definition into a draft: parsed, its effect raised to what its request
 * implies (a model can't call a POST a read), fixtures dropped (it can't have recorded any).
 */
export function proposedDefinition(
  json: string,
  overrides: { key?: string } = {},
): { ok: true; definition: CapabilityDefinition } | { ok: false; error: string } {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return { ok: false, error: "The draft isn't JSON" };
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    return { ok: false, error: "The draft isn't an object" };
  const { fixtures: _f, ...rest } = value as Record<string, unknown>;
  const parsed = parseCapability({
    ...rest,
    version: CAPABILITY_VERSION,
    ...(overrides.key ? { key: overrides.key } : {}),
  });
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.issues
        .slice(0, 3)
        .map((i) => `${i.path}: ${i.message}`)
        .join("; "),
    };
  }
  const def = parsed.definition;
  return { ok: true, definition: { ...def, effect: atLeastEffect(def.effect, effectFloor(def)) } };
}

async function saveProposals(
  scope: WorkspaceScope,
  siteId: string,
  result: Awaited<ReturnType<typeof callModel>>,
  opts: { key?: string; note: string; limit: number },
): Promise<{ saved: SiteCapabilityVersion[]; refused: string[] }> {
  const saved: SiteCapabilityVersion[] = [];
  const refused: string[] = [];
  for (const c of result.proposal?.capabilities.slice(0, opts.limit) ?? []) {
    const draft = proposedDefinition(c.definition_json, { key: opts.key });
    if (!draft.ok) {
      refused.push(draft.error);
      continue;
    }
    try {
      saved.push(
        await saveCapabilityVersion(scope, siteId, {
          definition: draft.definition,
          source: "ai",
          note: (c.why || opts.note).slice(0, 500),
          aiCallId: result.aiCallId,
        }),
      );
    } catch (e) {
      refused.push(errorText(e));
    }
  }
  return { saved, refused };
}

/** The evidence of a recorded task, as the model sees it. */
export function recordingPrompt(input: {
  site: { name: string; startUrl: string; domains: string[] };
  capture: Capture;
  candidates: Candidate[];
}): string {
  const parts = [
    `Site: ${input.site.name}`,
    `Domains: ${input.site.domains.join(", ")}`,
    `Start URL: ${stripUrl(input.site.startUrl)}`,
    "",
    "What the person did (in order):",
  ];
  for (const a of input.capture.actions.slice(-60)) {
    const t = a.target;
    const target = t
      ? [
          t.role,
          t.name ? `"${t.name}"` : null,
          t.label ? `label "${t.label}"` : null,
          `css ${t.css}`,
        ]
          .filter(Boolean)
          .join(" ")
      : "";
    const value = a.value === null ? "" : ` value ${JSON.stringify(a.value.slice(0, 40))}`;
    parts.push(
      `- ${a.kind} ${target}${value}${a.key ? ` key ${a.key}` : ""} on ${stripUrl(a.url)}`,
    );
  }
  parts.push(
    "",
    "Requests the page made (same-site; header names only; bodies as shapes with short samples):",
  );
  const domains = input.site.domains;
  const relevant = input.capture.exchanges.filter(
    (e) => e.resourceType === "fetch" || e.resourceType === "xhr" || e.resourceType === "document",
  );
  for (const e of relevant.slice(-40)) {
    let host = "";
    try {
      host = new URL(e.url).hostname;
    } catch {
      continue;
    }
    if (!domains.some((d) => host === d || host.endsWith(`.${d}`))) continue;
    parts.push(JSON.stringify(exchangeForModel(e)));
  }
  if (input.candidates.length) {
    parts.push("", "Detection already drafted these (improve on them, or cover what they miss):");
    for (const c of input.candidates) parts.push(`- ${c.draft.key}: ${c.label} (${c.effect})`);
  }
  parts.push("", "Write the capabilities this task shows (at most 3; usually 1).");
  return parts.join("\n");
}

/** Drafts capabilities from a recorded task's capture. */
export async function proposeFromRecording(
  scope: WorkspaceScope,
  site: typeof schema.connectors.$inferSelect,
  input: { capture: Capture; candidates: Candidate[] },
  llm: LlmConfig,
): Promise<{ saved: SiteCapabilityVersion[]; refused: string[]; error: string | null }> {
  const { startUrl, domains } = siteConfigOf(site);
  const result = await callModel(
    scope,
    llm,
    recordingPrompt({
      site: { name: site.name, startUrl, domains },
      capture: input.capture,
      candidates: input.candidates,
    }),
  );
  if (!result.proposal) return { saved: [], refused: [], error: result.error };
  const out = await saveProposals(scope, site.id, result, {
    note: result.proposal.reason || "AI proposal",
    limit: 3,
  });
  return { ...out, error: null };
}

/**
 * Asks the AI for capability drafts: from a recorded task (`runId`), or, with `versionId`, a
 * repair of that version from its drift (or its last failed test).
 */
export async function proposeSiteCapability(
  scope: WorkspaceScope,
  siteId: string,
  input: { runId?: string | null; versionId?: string | null },
  deps: { llm?: LlmConfig | null },
): Promise<SiteCapabilityVersion[]> {
  const why = await capabilityAiUnavailable(scope, deps.llm);
  if (why) throw new ValidationError(why);
  const site = await requireSite(scope, siteId);
  const { startUrl, domains } = siteConfigOf(site);
  if (input.versionId) {
    const row = await scope.findById(schema.siteCapabilityVersions, input.versionId);
    if (!row || row.connectorId !== siteId) throw new NotFoundError("Capability version not found");
    const parsed = parseCapability(row.definition);
    if (!parsed.ok)
      throw new ValidationError("This version's definition is invalid; fix it by hand");
    const { fixtures, ...current } = parsed.definition;
    const [lastTest] = await scope.findMany(schema.siteRuns, {
      where: eq(schema.siteRuns.capabilityVersionId, row.id),
      orderBy: desc(schema.siteRuns.createdAt),
      limit: 1,
    });
    const recorded = fixtures?.[0]?.responses?.at(-1);
    const recordedShape = (() => {
      if (!recorded) return null;
      try {
        return shapeOf(JSON.parse(recorded.body), { samples: 2 });
      } catch {
        return `${recorded.contentType ?? "text"} (${recorded.body.length} bytes)`;
      }
    })();
    const prompt = [
      `Site: ${site.name}`,
      `Domains: ${domains.join(", ")}`,
      `Start URL: ${stripUrl(startUrl)}`,
      "",
      "This capability worked before and now fails. Write a corrected definition with the same key, input and effect; keep what still works.",
      "",
      "Current definition:",
      JSON.stringify(current, null, 2),
      "",
      `What fails: ${row.healthError ?? lastTest?.error ?? "unknown"}`,
      `Shape of the failing response: ${JSON.stringify(row.healthShape ?? (lastTest?.observations as { shape?: unknown } | undefined)?.shape ?? null)}`,
      ...(recordedShape
        ? [`Shape of the response when it worked: ${JSON.stringify(recordedShape)}`]
        : []),
      ...(lastTest
        ? [
            "",
            "Last test run:",
            ...(lastTest.log as { message: string }[]).slice(-15).map((l) => `- ${l.message}`),
          ]
        : []),
    ].join("\n");
    const result = await callModel(scope, deps.llm!, prompt);
    if (!result.proposal)
      throw new ValidationError(`The AI proposal was unusable: ${result.error ?? "no answer"}`);
    const out = await saveProposals(scope, siteId, result, {
      key: row.key,
      note: result.proposal.reason || `AI repair of v${row.version}`,
      limit: 1,
    });
    if (!out.saved.length)
      throw new ValidationError(`The AI repair was refused: ${out.refused[0] ?? "no draft"}`);
    return out.saved;
  }
  if (!input.runId) throw new ValidationError("Pick a recording or a version to repair");
  const run = await scope.findById(schema.siteRuns, input.runId);
  if (!run || run.connectorId !== siteId || run.kind !== "record")
    throw new NotFoundError("Recording not found");
  const obs = run.observations as { capture?: Capture };
  if (!obs.capture) throw new ValidationError("That recording has no capture");
  const out = await proposeFromRecording(
    scope,
    site,
    { capture: obs.capture, candidates: detectCandidates(obs.capture, domains) },
    deps.llm!,
  );
  if (out.error) throw new ValidationError(out.error);
  if (!out.saved.length)
    throw new ValidationError(`The AI drafts were refused: ${out.refused[0] ?? "none came back"}`);
  return out.saved;
}
