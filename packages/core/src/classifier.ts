/**
 * The classifier's LLM step (ADR 0010): picks one route among the candidates rules left,
 * with a confidence. Runs through OpenRouter's chat completions API with a strict JSON
 * schema whose `route` enum is exactly the candidate keys, so the answer is always one of
 * them. Every call (request, response, error, timing, usage) is written to `ai_calls`.
 *
 * Optional by design: with no API key, or AI off for the workspace, ambiguous items go to
 * triage instead.
 */
import { schema } from "@scrapbook/db";
import type { FetchFn } from "@scrapbook/signals";

import type { WorkspaceScope } from "./scope";

export type LlmConfig = {
  apiKey: string;
  model: string;
  /** Defaults to OpenRouter. */
  baseUrl?: string;
  fetch?: FetchFn;
  timeoutMs?: number;
};

export const DEFAULT_CLASSIFIER_MODEL = "anthropic/claude-sonnet-5.5";
const OPENROUTER_URL = "https://openrouter.ai/api/v1";

export type CandidateRoute = {
  key: string;
  path: string[];
  description: string | null;
  examples: string[];
};

export type ClassifyInput = {
  url: string | null;
  text: string | null;
  signals: Record<string, unknown>;
  candidates: CandidateRoute[];
  /** Recent choices the user made by hand, as few-shot examples. */
  history: { item: string; path: string[] }[];
};

export type LlmChoice = { key: string; confidence: number; reason: string };

export type ClassifyResult = {
  choice: LlmChoice | null;
  error: string | null;
  aiCallId: string;
  model: string;
};

const SYSTEM_PROMPT = `You sort links and notes a person saved into one of their routes.

Pick the single route the person most likely wants for this item, using the URL, the page's signals (title, description, captions, structured-data types) and each route's description and examples. Routes are shown as paths: "A › B" means route B inside group A.

confidence is your probability (0 to 1) that the person would pick the same route. Be calibrated: when the item could reasonably belong to another listed route, or the signals are too thin to tell, give a confidence below 0.6. reason is one short sentence a person can scan.`;

const SIGNAL_KEYS = [
  "title",
  "description",
  "caption",
  "siteName",
  "ogType",
  "jsonLdTypes",
  "author",
  "provider",
] as const;

function clip(value: unknown, max = 600): string {
  const s = typeof value === "string" ? value : JSON.stringify(value);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** The user message: the item, the candidate routes and a few past choices. */
export function buildClassifyPrompt(input: ClassifyInput): string {
  const lines: string[] = ["Item:"];
  if (input.url) lines.push(`- URL: ${input.url}`);
  if (input.text && input.text !== input.url) lines.push(`- Shared text: ${clip(input.text)}`);
  for (const key of SIGNAL_KEYS) {
    const v = input.signals[key];
    if (v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length)) continue;
    lines.push(`- ${key}: ${clip(v)}`);
  }
  lines.push("", "Routes:");
  for (const c of input.candidates) {
    lines.push(`- ${c.key}: ${c.path.join(" › ")}`);
    if (c.description) lines.push(`  ${clip(c.description, 400)}`);
    for (const ex of c.examples.slice(0, 5)) lines.push(`  e.g. ${clip(ex, 200)}`);
  }
  if (input.history.length) {
    lines.push("", "Recent choices the person made:");
    for (const h of input.history) lines.push(`- ${clip(h.item, 200)} → ${h.path.join(" › ")}`);
  }
  return lines.join("\n");
}

export function classifyRequestBody(input: ClassifyInput, model: string) {
  return {
    model,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: buildClassifyPrompt(input) },
    ],
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "route_choice",
        strict: true,
        schema: {
          type: "object",
          properties: {
            route: { type: "string", enum: input.candidates.map((c) => c.key) },
            confidence: { type: "number" },
            reason: { type: "string" },
          },
          required: ["route", "confidence", "reason"],
          additionalProperties: false,
        },
      },
    },
    // ADR 0010: low reasoning effort, no temperature (rejected with reasoning), and only
    // providers that honour every parameter (structured outputs).
    reasoning: { effort: "low" },
    provider: { require_parameters: true },
  };
}

type ChatResponse = {
  choices?: { message?: { content?: string | null } }[];
  usage?: Record<string, unknown>;
  error?: { message?: string };
};

/** Parses the model's answer; null when it isn't a valid choice among the candidates. */
export function parseChoice(content: string, keys: string[]): LlmChoice | null {
  let parsed: unknown;
  try {
    // Some providers wrap JSON in a code fence despite the schema.
    parsed = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    return null;
  }
  const p = parsed as { route?: unknown; confidence?: unknown; reason?: unknown };
  if (typeof p.route !== "string" || !keys.includes(p.route)) return null;
  const confidence = typeof p.confidence === "number" ? p.confidence : Number(p.confidence);
  return {
    key: p.route,
    confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0,
    reason: typeof p.reason === "string" ? p.reason.slice(0, 500) : "",
  };
}

/** One classification call. Never throws: failures come back as `error` (and are logged). */
export async function classifyWithLlm(
  scope: WorkspaceScope,
  input: ClassifyInput,
  llm: LlmConfig,
  /** Logged with the call: `classify`, or `eval` for harness replays. */
  purpose = "classify",
): Promise<ClassifyResult> {
  const body = classifyRequestBody(input, llm.model);
  const started = Date.now();
  const fetchFn = llm.fetch ?? (globalThis.fetch as FetchFn);
  let response: unknown = null;
  let usage: unknown = null;
  let choice: LlmChoice | null = null;
  let error: string | null = null;
  try {
    const res = await fetchFn(`${llm.baseUrl ?? OPENROUTER_URL}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${llm.apiKey}`,
        "content-type": "application/json",
        "x-title": "Scrapbook",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(llm.timeoutMs ?? 30_000),
    });
    const json = (await res.json().catch(() => null)) as ChatResponse | null;
    response = json;
    usage = json?.usage ?? null;
    if (!res.ok || !json) {
      error = `The model API answered ${res.status}: ${json?.error?.message ?? res.statusText}`;
    } else {
      const content = json.choices?.[0]?.message?.content ?? "";
      choice = parseChoice(
        content,
        input.candidates.map((c) => c.key),
      );
      if (!choice) error = "The model's answer wasn't one of the routes";
    }
  } catch (e) {
    error = `The model API call failed: ${(e as Error).message}`;
  }
  const call = await scope.insert(schema.aiCalls, {
    purpose,
    model: llm.model,
    request: body,
    response,
    error,
    durationMs: Date.now() - started,
    usage,
  });
  return { choice, error, aiCallId: call.id, model: llm.model };
}
