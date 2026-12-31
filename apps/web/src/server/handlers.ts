import { createApi } from "./api";
import { serveFile } from "./files";
import { boot, services } from "./services";

const api = createApi(services);

export async function handleRpc(request: Request) {
  await boot();
  return api.handleRpc(request);
}

export async function handleOpenApi(request: Request) {
  await boot();
  return api.handleRest(request);
}

export async function handleMcp(request: Request) {
  await boot();
  const { handleMcpRequest } = await import("@scrapbook/mcp");
  return handleMcpRequest(request, { db: services.db, appUrl: services.appUrl });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `GET /api/exports/{id}`: streams a finished workspace export to its owner. */
export async function handleExportDownload(request: Request, id: string) {
  await boot();
  const session = await services.auth.api
    .getSession({ headers: request.headers })
    .catch(() => null);
  if (!session) return new Response("Sign in to download exports", { status: 401 });
  if (!UUID.test(id)) return new Response("Not found", { status: 404 });
  const { exportFileForOwner } = await import("@scrapbook/core");
  const file = await exportFileForOwner(services.db, session.user.id, id, services.exportDir);
  if (!file) return new Response("Not found", { status: 404 });
  const { createReadStream } = await import("node:fs");
  const { stat } = await import("node:fs/promises");
  const { Readable } = await import("node:stream");
  const info = await stat(file.path).catch(() => null);
  if (!info) return new Response("The export file is missing", { status: 410 });
  return new Response(Readable.toWeb(createReadStream(file.path)) as ReadableStream, {
    headers: {
      "content-type": "application/zip",
      "content-length": String(info.size),
      "content-disposition": `attachment; filename="${file.filename}"`,
      "cache-control": "private, no-store",
    },
  });
}

/** `GET /api/files/{id}`: an uploaded file, to the owner of its workspace. */
export async function handleFileDownload(request: Request, id: string) {
  await boot();
  return serveFile(services, request, id);
}
