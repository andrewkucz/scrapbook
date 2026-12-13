import type { Auth, Session } from "@scrapbook/auth";
import type { JobRuntime, SecretBox } from "@scrapbook/core";
import type { Database } from "@scrapbook/db";

/** Base context for every oRPC call. Services are injected so the router is testable. */
export type RequestContext = {
  headers: Headers;
  session: Session | null;
  db: Database;
  jobs: JobRuntime;
  /** Encrypts and decrypts account credentials (`SECRETS_MASTER_KEY`). */
  box: SecretBox;
};

export type Services = { db: Database; auth: Auth; jobs: JobRuntime; box: SecretBox };

/** Who is calling, from request headers (session cookie or `x-api-key`). */
export async function createContext(services: Services, headers: Headers): Promise<RequestContext> {
  // Better Auth throws on a bad or expired API key; treat it like no credentials (→ 401).
  const session = await services.auth.api.getSession({ headers }).catch(() => null);
  return { headers, session, db: services.db, jobs: services.jobs, box: services.box };
}
