import { WORKSPACE_COOKIE } from "@scrapbook/contract";
import { finishOAuth } from "@scrapbook/core";
import { createFileRoute } from "@tanstack/react-router";

import { auth, boot, box, db, weaver } from "@/server/services";

/**
 * Where Scrape Weaver sends the browser after an OAuth flow (ADR 0038), with `connection=<id>`
 * and the hub's sealed `state`, or `error`. Links the connection as an account, then returns to
 * the connector page in the workspace the flow started in. Tokens never come here.
 */
export const Route = createFileRoute("/api/connect/$provider/return")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        await boot();
        const url = new URL(request.url);
        const back = (path: string, headers: Record<string, string> = {}) =>
          new Response(null, { status: 302, headers: { location: path, ...headers } });

        const session = await auth.api.getSession({ headers: request.headers }).catch(() => null);
        if (!session) return back("/login");

        const state = url.searchParams.get("state");
        const connectionId = url.searchParams.get("connection");
        const error = url.searchParams.get("error");
        if (!state || (!connectionId && !error)) {
          return back(
            `/connectors?oauthError=${encodeURIComponent(error ?? "missing connection")}`,
          );
        }
        try {
          const done = await finishOAuth(db, box, weaver, {
            provider: params.provider,
            state,
            connectionId,
            error,
            userId: session.user.id,
          });
          return back(`/connectors/${done.connectorId}?connected=${done.accountId}`, {
            "set-cookie": `${WORKSPACE_COOKIE}=${done.workspaceId}; Path=/; Max-Age=31536000; SameSite=Lax`,
          });
        } catch (e) {
          const message = e instanceof Error ? e.message : "Couldn't connect the account";
          return back(`/connectors?oauthError=${encodeURIComponent(message)}`);
        }
      },
    },
  },
});
