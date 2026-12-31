import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";

import { fileForOwner, fileHeaders } from "@scrapbook/core";

import { type Services, createContext } from "./context";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Streams an upload to its owner (ADR 0040). Free of singletons so tests can call it. */
export async function serveFile(services: Services, request: Request, id: string) {
  const { session, db, filesDir } = await createContext(services, request.headers);
  if (!session) return new Response("Sign in to see files", { status: 401 });
  const file = UUID.test(id) ? await fileForOwner(db, session.user.id, id, filesDir) : null;
  if (!file) return new Response("Not found", { status: 404 });
  const info = await stat(file.path).catch(() => null);
  if (!info) return new Response("The file is missing", { status: 410 });
  return new Response(Readable.toWeb(createReadStream(file.path)) as ReadableStream, {
    headers: { ...fileHeaders(file), "content-length": String(info.size) },
  });
}
