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
