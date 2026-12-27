/**
 * Scrape Weaver (ADR 0038): where websites, their sign-ins and sessions, the bridge and OAuth
 * tokens live. The hub reaches it with `@scrapeloom/client` and one API token
 * (`SCRAPE_WEAVER_URL`, `SCRAPE_WEAVER_TOKEN`). It never holds a password, a cookie or a
 * refresh token: accounts store only a Weaver connection id.
 */
import {
  type FetchLike,
  WeaverError,
  type WeaverClient,
  connectionFetch,
  createWeaverClient,
} from "@scrapeloom/client";

import { ConflictError, NotFoundError, ValidationError } from "./errors";

export { WeaverError, connectionFetch };
export type {
  Capability as WeaverCapability,
  Connection as WeaverConnection,
  OAuthApp as WeaverOAuthApp,
  Site as WeaverSite,
  WeaverClient,
} from "@scrapeloom/client";

/** A configured Weaver: the client and the server's public URL (for links to its pages). */
export type Weaver = { client: WeaverClient; url: string };

export const WEAVER_NOT_CONFIGURED =
  "Scrape Weaver isn't set up here: set SCRAPE_WEAVER_URL and SCRAPE_WEAVER_TOKEN";

/** The hub's Weaver, or null when it isn't configured (websites and OAuth are then off). */
export function createWeaver(config: {
  url?: string | null;
  token?: string | null;
  fetch?: FetchLike;
}): Weaver | null {
  const url = config.url?.trim().replace(/\/+$/, "");
  const token = config.token?.trim();
  if (!url || !token) return null;
  return { client: createWeaverClient({ url, token, fetch: config.fetch }), url };
}

export function requireWeaver(weaver: Weaver | null | undefined): Weaver {
  if (!weaver) throw new ConflictError(WEAVER_NOT_CONFIGURED);
  return weaver;
}

/** A Weaver error as the hub's own, so the API answers with the right status and message. */
export function fromWeaverError(e: unknown): unknown {
  if (!(e instanceof WeaverError)) return e;
  switch (e.code) {
    case "NOT_FOUND":
      return new NotFoundError(e.message);
    case "CONFLICT":
      return new ConflictError(e.message);
    case "UNAUTHENTICATED":
    case "NOT_ALLOWED":
      return new ConflictError(
        `Scrape Weaver refused the hub's token (${e.message}); check SCRAPE_WEAVER_TOKEN`,
      );
    case "BAD_REQUEST":
      return new ValidationError(
        e.message,
        (e.issues ?? []).map((i) => ({ field: i.path || null, message: i.message })),
      );
    default:
      return new ValidationError(e.message);
  }
}

/** Runs a Weaver call; its errors become the hub's (404 → not found, 409 → conflict, …). */
export async function viaWeaver<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    throw fromWeaverError(e);
  }
}
