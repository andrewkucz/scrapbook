/**
 * Scrape Weaver (ADR 0038, 0039): each workspace pairs with a Weaver account on Weaver's own
 * page and keeps the scoped token it gets as its grant. Every step the person takes (pairing,
 * connecting, picking or signing in accounts) happens on Weaver's pages; the hub polls a
 * connect session to learn the result. The hub needs only `SCRAPE_WEAVER_URL`.
 */
import { oc } from "@orpc/contract";
import { z } from "zod";

/**
 * - `pending`: waiting for the person on `url`.
 * - `working`: a sign-in is running (repairs).
 * - `waiting`: it needs the person on `url` (`waitingFor` says what for).
 * - `completed`, `declined`, `failed` (`error` says why), `expired`, `cancelled`: settled.
 */
export const weaverSessionStatusSchema = z.enum([
  "pending",
  "working",
  "waiting",
  "completed",
  "declined",
  "failed",
  "expired",
  "cancelled",
]);
export type WeaverSessionStatus = z.infer<typeof weaverSessionStatusSchema>;

/** A connect session as the hub sees it. */
export const weaverSessionSchema = z.object({
  id: z.uuid(),
  /** `pair`: connecting the workspace to Weaver. `connect`: connecting accounts. */
  purpose: z.enum(["pair", "connect"]),
  status: weaverSessionStatusSchema,
  /** Weaver's page for the person. */
  url: z.string(),
  /** Shown on both sides, so the person can tell the request is theirs. */
  code: z.string(),
  waitingFor: z.string().nullable(),
  error: z.string().nullable(),
  expiresAt: z.iso.datetime(),
  /** `connect`, completed: the accounts linked in this workspace. */
  accounts: z.array(z.object({ id: z.uuid(), provider: z.string(), label: z.string() })),
  /** `connect`, completed with website logins: the website they belong to here. */
  siteId: z.uuid().nullable(),
  /**
   * `connect`, completed: connections the person shared that couldn't be used here (an OAuth
   * account of another app, say), and why. They were given back to Weaver.
   */
  skipped: z.array(z.object({ label: z.string(), reason: z.string() })),
});
export type WeaverSession = z.infer<typeof weaverSessionSchema>;

export const weaverSessionStartedSchema = z.object({
  sessionId: z.uuid(),
  /** Open this in a new tab: Weaver's page for the person. */
  url: z.string(),
  code: z.string(),
  expiresAt: z.iso.datetime(),
});
export type WeaverSessionStarted = z.infer<typeof weaverSessionStartedSchema>;

export const weaverStatusSchema = z.object({
  /** False when `SCRAPE_WEAVER_URL` isn't set. */
  configured: z.boolean(),
  url: z.string().nullable(),
  /** The workspace's grant; null until it's connected. */
  grant: z
    .object({
      /** `disconnected`: Weaver turned the token away (revoked there): connect again. */
      state: z.enum(["connected", "disconnected"]),
      /** The Weaver account that approved it. */
      user: z.string(),
      connectedAt: z.iso.datetime(),
      /** What the grant covers, as Weaver says now; null when it couldn't be asked. */
      access: z
        .object({
          connections: z.number().int(),
          maxEffect: z.enum(["read", "write", "destructive"]),
        })
        .nullable(),
    })
    .nullable(),
  /** With `sessionId`: the pairing session, after waiting up to 15 s for a change. */
  session: weaverSessionSchema.nullable(),
});
export type WeaverStatus = z.infer<typeof weaverStatusSchema>;

const weaver = {
  status: oc
    .route({
      method: "GET",
      path: "/weaver",
      tags: ["weaver"],
      summary: "Whether this workspace is connected to Scrape Weaver",
    })
    .input(z.object({ sessionId: z.uuid().optional() }))
    .output(weaverStatusSchema),
  /**
   * Starts connecting the workspace to a Scrape Weaver account: open `url`, check the code, and
   * allow it there. Then poll `weaver.status` with the `sessionId`. Fails with 409 while the
   * workspace is connected.
   */
  pair: oc
    .route({
      method: "POST",
      path: "/weaver/pair",
      tags: ["weaver"],
      summary: "Connect this workspace to Scrape Weaver",
    })
    .input(z.object({}))
    .output(weaverSessionStartedSchema),
  /** Cancels a pairing or connect session that hasn't settled. */
  cancel: oc
    .route({
      method: "POST",
      path: "/weaver/sessions/{sessionId}/cancel",
      tags: ["weaver"],
      summary: "Cancel a Scrape Weaver session",
    })
    .input(z.object({ sessionId: z.uuid() }))
    .output(weaverSessionSchema),
  /**
   * Revokes the workspace's grant in Weaver and forgets it here. Its websites and accounts stay,
   * but don't work until the workspace is connected and they're connected again.
   */
  disconnect: oc
    .route({
      method: "POST",
      path: "/weaver/disconnect",
      tags: ["weaver"],
      summary: "Disconnect this workspace from Scrape Weaver",
    })
    .input(z.object({}))
    .output(z.object({ ok: z.boolean() })),
};

export const weaverContract = { weaver };
