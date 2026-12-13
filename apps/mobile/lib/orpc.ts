import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import type { ApiClient } from "@scrapbook/contract";
import { QueryClient } from "@tanstack/react-query";
import { fetch as expoFetch } from "expo/fetch";

import { ENV } from "@/src/env";

import { authClient } from "./auth-client";

export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30 * 1000 } },
});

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
  async headers() {
    const cookie = await authClient.getCookie();
    return cookie ? { Cookie: cookie } : {};
  },
});

export const client: ApiClient = createORPCClient(link);

export const orpc = createTanstackQueryUtils(client);
