import { WORKSPACE_COOKIE } from "@scrapbook/contract";
import { finishOAuth } from "@scrapbook/core";
import { createFileRoute } from "@tanstack/react-router";

import { appUrl, auth, boot, box, db } from "@/server/services";

/** OAuth redirect target (ADR 0012): stores the account, then returns to the connector page. */
export const Route = createFileRoute("/api/connect/$provider/callback")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        await boot();
        const url = new URL(request.url);
        const back = (path: string, headers: Record<string, string> = {}) =>
          new Response(null, { status: 302, headers: { location: path, ...headers } });

        const session = await auth.api.getSession({ headers: request.headers }).catch(() => null);
        if (!session) return back("/login");

        const error = url.searchParams.get("error");
        const code = url.searchParams.get("code");
        const state = url.searchParams.get("state");
        if (error || !code || !state) {
          const reason = url.searchParams.get("error_description") ?? error ?? "missing code";
          return back(`/connectors?oauthError=${encodeURIComponent(reason)}`);
        }
        try {
          const done = await finishOAuth(db, box, {
            provider: params.provider,
            state,
            code,
            userId: session.user.id,
            appUrl,
          });
          // Land in the workspace the flow started in.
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
