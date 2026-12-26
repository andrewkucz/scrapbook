/**
 * The bridge protocol (ADR 0032): JSON messages over one WebSocket that the bridge opens to the
 * hub (`/api/bridge/connect`, `Authorization: Bearer sbb_…`). The hub sends commands; the bridge
 * answers each with a result and reports page events.
 *
 * Commands are a closed set validated on the bridge. None of them runs code the hub sends, and
 * each acts on one browser session (an isolated browser context) the hub opened.
 */
import { z } from "zod";

import { STEP_KEYS, pageCheckSchema, targetSchema } from "./definition";
import type { Capture } from "./capture";
import type { NetworkEntry, PageInfo, PageSnapshot, StorageState } from "./snapshot";
import { storageStateSchema } from "./snapshot";

/**
 * 2 added `select`, `extract`, `record` and `capture` (site capabilities, ADR 0035). A version 1
 * bridge still serves sign-ins; the hub refuses version 2 commands to it with a clear message.
 */
export const BRIDGE_PROTOCOL = 2;

/** Commands a bridge speaking protocol 1 doesn't know. */
export const PROTOCOL_2_OPS = new Set(["select", "extract", "record", "capture"]);
export const BRIDGE_TOKEN_PREFIX = "sbb_";
export const BRIDGE_PATH = "/api/bridge/connect";

const sessionId = z.string().regex(/^[A-Za-z0-9:_-]{1,100}$/, "Invalid session id");
const domains = z.array(z.string().min(1).max(253)).min(1).max(20);
const timeoutMs = z.number().int().min(100).max(120_000).optional();

export const commandSchema = z.discriminatedUnion("op", [
  /**
   * Opens an isolated browser session. `domains` bound where the hub may navigate it.
   * `storageState` restores a signed-in session.
   */
  z.object({
    op: z.literal("open"),
    session: sessionId,
    domains,
    storageState: storageStateSchema.nullish(),
    userAgent: z.string().max(500).nullish(),
  }),
  z.object({ op: z.literal("close"), session: sessionId }),
  z.object({ op: z.literal("navigate"), session: sessionId, url: z.url(), timeoutMs }),
  z.object({ op: z.literal("snapshot"), session: sessionId }),
  z.object({ op: z.literal("screenshot"), session: sessionId }),
  z.object({ op: z.literal("click"), session: sessionId, target: targetSchema, timeoutMs }),
  z.object({
    op: z.literal("fill"),
    session: sessionId,
    target: targetSchema,
    value: z.string().max(2000),
    timeoutMs,
  }),
  /**
   * Types a credential. The bridge checks the element's frame is on one of `domains` right
   * before typing, never logs the value, and scrubs it from what it reports later.
   */
  z.object({
    op: z.literal("fillSecret"),
    session: sessionId,
    target: targetSchema,
    value: z.string().max(4000),
    domains,
    timeoutMs,
  }),
  z.object({
    op: z.literal("press"),
    session: sessionId,
    key: z.enum(STEP_KEYS),
    target: targetSchema.optional(),
    timeoutMs,
  }),
  z.object({
    op: z.literal("waitFor"),
    session: sessionId,
    target: targetSchema.optional(),
    urlIncludes: z.string().max(300).optional(),
    timeoutMs: z.number().int().min(100).max(120_000),
  }),
  /** Evaluates a page check on the current page, without navigating. */
  z.object({ op: z.literal("check"), session: sessionId, check: pageCheckSchema }),
  /** The session's cookies and storage: secret, so only the hub sees it, sealed at once. */
  z.object({
    op: z.literal("storageState"),
    session: sessionId,
    indexedDB: z.boolean().optional(),
  }),
  z.object({ op: z.literal("network"), session: sessionId, clear: z.boolean().optional() }),
  /** Picks an option of a `<select>` by value or label. */
  z.object({
    op: z.literal("select"),
    session: sessionId,
    target: targetSchema,
    value: z.string().max(500),
    timeoutMs,
  }),
  /**
   * Reads text and attributes by selector: once per `container` match, or once for the page.
   * A fixed script in the bridge does the reading; field values are never read.
   */
  z.object({
    op: z.literal("extract"),
    session: sessionId,
    container: z.string().min(1).max(500).optional(),
    fields: z
      .array(
        z.object({
          name: z.string().min(1).max(60),
          css: z.string().min(1).max(500).optional(),
          attribute: z
            .string()
            .min(1)
            .max(100)
            .refine((a) => a.toLowerCase() !== "value", "Field values are never read")
            .optional(),
        }),
      )
      .min(1)
      .max(30),
    limit: z.number().int().min(1).max(500).optional(),
    timeoutMs,
  }),
  /**
   * Starts (or stops) recording the session: same-site requests with their bodies, and the
   * person's clicks and fills as targets. Redacted on the bridge before `capture` returns it.
   */
  z.object({ op: z.literal("record"), session: sessionId, on: z.boolean() }),
  z.object({ op: z.literal("capture"), session: sessionId, clear: z.boolean().optional() }),
  /** Brings the session's window to the front so the person can take over. */
  z.object({ op: z.literal("focus"), session: sessionId }),
  z.object({ op: z.literal("list") }),
]);
export type Command = z.infer<typeof commandSchema>;
export type CommandOp = Command["op"];
export type CommandOf<O extends CommandOp> = Extract<Command, { op: O }>;

export type CheckResult = { ok: boolean; failures: string[]; url: string };

export type CommandResults = {
  open: { userAgent: string };
  close: Record<string, never>;
  navigate: PageInfo & { status: number | null };
  snapshot: PageSnapshot;
  screenshot: { image: string; url: string };
  click: PageInfo;
  fill: PageInfo;
  fillSecret: PageInfo;
  press: PageInfo;
  waitFor: PageInfo;
  check: CheckResult;
  storageState: { state: StorageState; userAgent: string };
  network: { entries: NetworkEntry[] };
  select: PageInfo;
  extract: { items: Record<string, string | null>[]; url: string };
  record: { recording: boolean };
  capture: { capture: Capture; url: string };
  focus: Record<string, never>;
  list: { sessions: { session: string; url: string; title: string }[] };
};

/** Why a command failed, for the hub to react to (e.g. wait for the person on `not_found`). */
export type BridgeErrorCode =
  | "invalid"
  | "no_session"
  | "not_found"
  | "timeout"
  | "domain"
  | "private"
  | "closed"
  | "failed";

export type BridgeEvent =
  | { kind: "page"; session: string; url: string; title: string }
  | { kind: "closed"; session: string };

export type BridgeHello = {
  t: "hello";
  protocol: number;
  version: string;
  browser: string;
  headless: boolean;
  platform: string;
};

export type BridgeMessage =
  | BridgeHello
  | { t: "result"; id: string; ok: true; data: unknown }
  | { t: "result"; id: string; ok: false; error: string; code: BridgeErrorCode }
  | { t: "event"; event: BridgeEvent }
  | { t: "pong"; at: number };

export type HubMessage =
  | { t: "welcome"; protocol: number; workspace: string; name: string }
  | { t: "cmd"; id: string; cmd: Command }
  | { t: "ping"; at: number };

/** Parses a message from the bridge; null when it isn't one. */
export function parseBridgeMessage(raw: string): BridgeMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const t = (value as { t?: unknown }).t;
  if (t === "hello" || t === "result" || t === "event" || t === "pong") {
    return value as BridgeMessage;
  }
  return null;
}

/** Parses a message from the hub; null when it isn't one (commands are validated separately). */
export function parseHubMessage(raw: string): HubMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const t = (value as { t?: unknown }).t;
  return t === "welcome" || t === "cmd" || t === "ping" ? (value as HubMessage) : null;
}

export class BridgeError extends Error {
  constructor(
    message: string,
    readonly code: BridgeErrorCode,
  ) {
    super(message);
    this.name = "BridgeError";
  }
}
