import type { Auth, Session } from "@scrapbook/auth";
import type { InboxDeps, JobRuntime, LlmConfig, SecretBox, WeaverServer } from "@scrapbook/core";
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
  /**
   * Scrape Weaver (ADR 0038, 0039): websites, their logins, OAuth accounts. Each workspace uses
   * it with its own grant (`weaverFor`). Null when not set up.
   */
  weaver: WeaverServer | null;
  /** Public URL of the app. */
  appUrl: string;
  /** The classifier's LLM step; null when no API key is configured (AI off). */
  llm: LlmConfig | null;
  /** The model the LLM step uses (shown even when it isn't configured). */
  classifierModel: string | null;
  /** Fetch for short links and page signals (tests pass a fake). */
  webFetch?: FetchFn;
  /** Where workspace exports are written. */
  exportDir: string;
  /** Where uploaded files are kept. */
  filesDir: string;
  /** Files in-app feedback as GitHub issues; null when no token is configured. */
  feedback: FeedbackConfig | null;
};

export type Services = {
  db: Database;
  auth: Auth;
  jobs: JobRuntime;
  box: SecretBox;
  appUrl: string;
  // Required, null when unconfigured: leaving one out (e.g. passing `import * as services`)
  // would silently turn the feature off, so it has to fail the type check instead.
  llm: LlmConfig | null;
  classifierModel?: string;
  weaver: WeaverServer | null;
  webFetch?: FetchFn;
  exportDir?: string;
  filesDir?: string;
  feedback: FeedbackConfig | null;
};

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
    weaver: services.weaver ?? null,
    appUrl: services.appUrl,
    llm: services.llm ?? null,
    classifierModel: services.classifierModel ?? services.llm?.model ?? null,
    webFetch: services.webFetch,
    exportDir: services.exportDir ?? "./data/exports",
    filesDir: services.filesDir ?? "./data/files",
    feedback: services.feedback ?? null,
  };
}
