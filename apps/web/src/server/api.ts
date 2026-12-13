/** oRPC handlers, free of process singletons so tests can mount them on a test database. */
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { OpenAPIReferencePlugin } from "@orpc/openapi/plugins";
import { ORPCError, onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import { API_KEY_HEADER } from "@scrapbook/auth";
import { WORKSPACE_HEADER } from "@scrapbook/contract";

import { type Services, createContext } from "./context";
import { router } from "./router";

export const RPC_PREFIX = "/api/rpc";
export const REST_PREFIX = "/api/v1";

/** Expected client errors (401, 404, validation) aren't worth a stack trace. */
const logError = (error: unknown) => {
  if (error instanceof ORPCError && error.status < 500) return;
  console.error("[api]", error);
};

export function createApi(services: Services) {
  /** `/api/rpc/*`: oRPC protocol for the web and Expo clients. */
  const rpc = new RPCHandler(router, { interceptors: [onError(logError)] });

  /** `/api/v1/*`: REST + OpenAPI for curl, scripts, n8n, Shortcuts. */
  const rest = new OpenAPIHandler(router, {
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
          servers: [{ url: REST_PREFIX }],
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

  const notFound = () => new Response("Not found", { status: 404 });

  return {
    async handleRpc(request: Request) {
      const context = await createContext(services, request.headers);
      const { response } = await rpc.handle(request, { prefix: RPC_PREFIX, context });
      return response ?? notFound();
    },
    async handleRest(request: Request) {
      const context = await createContext(services, request.headers);
      const { response } = await rest.handle(request, { prefix: REST_PREFIX, context });
      return response ?? notFound();
    },
  };
}
