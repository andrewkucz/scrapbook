import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { WORKSPACE_HEADER, type ApiClient } from "@scrapbook/contract";
import { QueryClient } from "@tanstack/react-query";
import { fetch as expoFetch } from "expo/fetch";

import { ENV } from "@/src/env";

import { authClient } from "./auth-client";
import { getWorkspaceId, setWorkspaceId } from "./workspace";

export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30 * 1000 } },
});

/** The session and current workspace, for calls that don't go through the client below. */
export async function authHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  const cookie = await authClient.getCookie();
  if (cookie) headers.Cookie = cookie;
  const workspaceId = getWorkspaceId();
  if (workspaceId) headers[WORKSPACE_HEADER] = workspaceId;
  return headers;
}

/** The same contract the web app uses, over `/api/rpc` (ADR 0013). */
const link = new RPCLink({
  url: `${ENV.EXPO_PUBLIC_API_URL}/api/rpc`,
  async fetch(request, init) {
    return expoFetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.method === "GET" ? undefined : await request.blob(),
      signal: request.signal,
      ...init,
      // Better Auth's Expo client keeps the session in SecureStore and forwards it below,
      // so the native cookie jar must stay out of it.
      credentials: "omit",
    });
  },
  headers: authHeaders,
});

export const client: ApiClient = createORPCClient(link);

export const orpc = createTanstackQueryUtils(client);

/** Switches the workspace every call is sent to and drops data cached for the old one. */
export function switchWorkspace(id: string | null): void {
  setWorkspaceId(id);
  // Drops every cached result and refetches the ones on screen with the new header.
  void queryClient.resetQueries();
}
