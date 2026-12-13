import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";

import { client } from "@/utils/orpc";

export const Route = createFileRoute("/_auth")({
  component: Outlet,
  beforeLoad: async () => {
    const me = await client.me.get().catch(() => null);
    if (!me) throw redirect({ to: "/login" });
    return { me };
  },
});
