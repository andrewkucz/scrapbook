import type { Session } from "@scrapbook/auth";

import { auth, db } from "./services";

/** Base context for every oRPC call: who is calling, from request headers (cookie or API key). */
export type RequestContext = {
  headers: Headers;
  session: Session | null;
};

export async function createContext(headers: Headers): Promise<RequestContext> {
  // Better Auth throws on a bad or expired API key; treat it like no credentials (→ 401).
  const session = await auth.api.getSession({ headers }).catch(() => null);
  return { headers, session };
}

export { db };
