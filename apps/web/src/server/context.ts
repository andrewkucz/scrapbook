import type { Auth, Session } from "@scrapbook/auth";
import {
  BridgeRegistry,
  type InboxDeps,
  type JobRuntime,
  type LlmConfig,
  type SecretBox,
} from "@scrapbook/core";
import type { Database } from "@scrapbook/db";

import type { FeedbackConfig } from "./feedback";

type FetchFn = NonNullable<InboxDeps["webFetch"]>;

/** Base context for every oRPC call. Services are injected so the router is testable. */
export type RequestContext = {
  headers: Headers;
  session: Session | null;
  db: Database;
  jobs: JobRuntime;
  /** Encrypts and decrypts account credentials (`SECRETS_MASTER_KEY`). */
  box: SecretBox;
  /** Connected local bridges, one per workspace (ADR 0032). */
  bridges: BridgeRegistry;
  /** Public URL of the app (OAuth redirect URIs). */
  appUrl: string;
  /** The classifier's LLM step; null when no API key is configured (AI off). */
  llm: LlmConfig | null;
  /** The model the LLM step uses (shown even when it isn't configured). */
  classifierModel: string | null;
  /** Site drafts' LLM (`SITES_MODEL`); null when no API key is configured. */
  sitesLlm: LlmConfig | null;
  /** The model site drafts use (shown even when it isn't configured). */
  sitesModel: string | null;
  /** Fetch for short links and page signals (tests pass a fake). */
  webFetch?: FetchFn;
  /** Where workspace exports are written. */
  exportDir: string;
  /** Files in-app feedback as GitHub issues; null when no token is configured. */
  feedback: FeedbackConfig | null;
};

export type Services = {
  db: Database;
  auth: Auth;
  jobs: JobRuntime;
  box: SecretBox;
  bridges?: BridgeRegistry;
  appUrl: string;
  // Required, null when unconfigured: leaving one out (e.g. passing `import * as services`)
  // would silently turn the feature off, so it has to fail the type check instead.
  llm: LlmConfig | null;
  classifierModel?: string;
  sitesLlm: LlmConfig | null;
  sitesModel?: string;
  webFetch?: FetchFn;
  exportDir?: string;
  feedback: FeedbackConfig | null;
};

/** Tests that don't pass a registry get an empty one: no bridge is ever connected there. */
const fallbackBridges = new BridgeRegistry();

/** Who is calling, from request headers (session cookie or `x-api-key`). */
export async function createContext(services: Services, headers: Headers): Promise<RequestContext> {
  // Better Auth throws on a bad or expired API key; treat it like no credentials (→ 401).
  const session = await services.auth.api.getSession({ headers }).catch(() => null);
  return {
    headers,
    session,
    db: services.db,
    jobs: services.jobs,
    box: services.box,
    bridges: services.bridges ?? fallbackBridges,
    appUrl: services.appUrl,
    llm: services.llm ?? null,
    classifierModel: services.classifierModel ?? services.llm?.model ?? null,
    sitesLlm: services.sitesLlm ?? null,
    sitesModel: services.sitesModel ?? services.sitesLlm?.model ?? null,
    webFetch: services.webFetch,
    exportDir: services.exportDir ?? "./data/exports",
    feedback: services.feedback ?? null,
  };
}
