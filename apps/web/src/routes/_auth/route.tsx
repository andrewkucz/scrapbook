import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";

import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth")({
  component: Outlet,
  beforeLoad: async ({ context }) => {
    // Always fresh (it carries the current workspace); cached so the header can read it too.
    const me = await context.queryClient
      .fetchQuery({ ...orpc.me.get.queryOptions(), staleTime: 0 })
      .catch(() => null);
    if (!me) throw redirect({ to: "/login" });
    return { me };
  },
});
