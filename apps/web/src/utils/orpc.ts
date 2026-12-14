import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { createRouterClient } from "@orpc/server";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import type { ApiClient } from "@scrapbook/contract";
import { QueryCache, QueryClient } from "@tanstack/react-query";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { toast } from "sonner";

import { createContext } from "@/server/context";
import { router } from "@/server/router";
import * as services from "@/server/services";

export function createQueryClient() {
  return new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => {
        // Queries that show their own error (e.g. editor previews) opt out of the toast.
        if (query.meta?.inlineError) return;
        toast.error(`Error: ${error.message}`, {
          action: { label: "retry", onClick: () => query.invalidate() },
        });
      },
    }),
    defaultOptions: { queries: { staleTime: 60 * 1000 } },
  });
}

/**
 * One API surface: during SSR the router is called in-process with the incoming request's
 * headers; in the browser the same contract goes over `/api/rpc`.
 */
const getClient = createIsomorphicFn()
  .server((): ApiClient =>
    createRouterClient(router, {
      context: () => createContext(services, getRequest().headers),
    }),
  )
  .client((): ApiClient =>
    createORPCClient(
      new RPCLink({
        url: `${window.location.origin}/api/rpc`,
        fetch: (url, options) => fetch(url, { ...options, credentials: "include" }),
      }),
    ),
  );

export const client: ApiClient = getClient();

export const orpc = createTanstackQueryUtils(client);
