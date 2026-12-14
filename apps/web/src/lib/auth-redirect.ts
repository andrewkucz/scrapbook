import type { QueryClient } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";

import { orpc } from "@/utils/orpc";

/** Sends a signed-in visitor to the dashboard instead of the sign-in or sign-up page. */
export async function redirectIfSignedIn(queryClient: QueryClient) {
  const me = await queryClient
    .fetchQuery({ ...orpc.me.get.queryOptions(), staleTime: 0 })
    .catch(() => null);
  if (me) throw redirect({ to: "/dashboard" });
}
