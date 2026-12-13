import { createApi } from "./api";
import * as services from "./services";

const api = createApi(services);

export async function handleRpc(request: Request) {
  await services.boot();
  return api.handleRpc(request);
}

export async function handleOpenApi(request: Request) {
  await services.boot();
  return api.handleRest(request);
}

export async function handleMcp(request: Request) {
  await services.boot();
  const { handleMcpRequest } = await import("@scrapbook/mcp");
  return handleMcpRequest(request, { db: services.db, appUrl: services.appUrl });
}
