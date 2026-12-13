import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { OpenAPIReferencePlugin } from "@orpc/openapi/plugins";
import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import { API_KEY_HEADER } from "@scrapbook/auth";
import { WORKSPACE_HEADER } from "@scrapbook/contract";

import { createContext } from "./context";
import { router } from "./router";
import { boot } from "./services";

const logError = (error: unknown) => console.error("[api]", error);

/** `/api/rpc/*`: oRPC protocol for the web and Expo clients. */
export const rpcHandler = new RPCHandler(router, { interceptors: [onError(logError)] });

/** `/api/v1/*`: REST + OpenAPI for curl, scripts, n8n, Shortcuts. */
export const openApiHandler = new OpenAPIHandler(router, {
  interceptors: [onError(logError)],
  plugins: [
    new OpenAPIReferencePlugin({
      schemaConverters: [new ZodToJsonSchemaConverter()],
      specPath: "/openapi.json",
      docsPath: "/docs",
      docsTitle: "scrapbook API",
      specGenerateOptions: {
        info: {
          title: "scrapbook API",
          version: "0.1.0",
          description: `Personal REST API. Authenticate with an API key in \`${API_KEY_HEADER}\`. Send \`${WORKSPACE_HEADER}\` to pick a workspace (defaults to your first).`,
        },
        servers: [{ url: "/api/v1" }],
        components: {
          securitySchemes: {
            apiKey: { type: "apiKey", in: "header", name: API_KEY_HEADER },
          },
        },
        security: [{ apiKey: [] }],
      },
    }),
  ],
});

export async function handleRpc(request: Request) {
  await boot();
  const { response } = await rpcHandler.handle(request, {
    prefix: "/api/rpc",
    context: await createContext(request.headers),
  });
  return response ?? new Response("Not found", { status: 404 });
}

export async function handleOpenApi(request: Request) {
  await boot();
  const { response } = await openApiHandler.handle(request, {
    prefix: "/api/v1",
    context: await createContext(request.headers),
  });
  return response ?? new Response("Not found", { status: 404 });
}
