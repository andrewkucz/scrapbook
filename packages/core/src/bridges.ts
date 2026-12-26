/**
 * The bridge (ADR 0032): a process on the owner's machine that drives a local browser for the
 * hub. It connects out to `/api/bridge/connect` with a workspace-bound token; the hub keeps one
 * live connection per workspace here and sends it commands from the bridge protocol.
 *
 * Connections live in this process (ADR 0006: one web process). Jobs that need a browser look
 * the workspace's bridge up in the registry and fail fast when it isn't connected.
 */
import { createHash, randomBytes } from "node:crypto";

import type { BridgeStatus, BridgeToken } from "@scrapbook/contract";
import { type Database, schema } from "@scrapbook/db";
import {
  BRIDGE_PROTOCOL,
  BRIDGE_TOKEN_PREFIX,
  BridgeError,
  type BridgeEvent,
  type BridgeHello,
  type CommandOf,
  type CommandOp,
  type CommandResults,
  type HubMessage,
  PROTOCOL_2_OPS,
  parseBridgeMessage,
} from "@scrapbook/sites/protocol";
import { desc, eq } from "drizzle-orm";

import { NotFoundError, ValidationError } from "./errors";
import { WorkspaceScope } from "./scope";

type TokenRow = typeof schema.bridgeTokens.$inferSelect;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

function helloOf(value: unknown): BridgeToken["lastHello"] {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const text = (x: unknown) => (typeof x === "string" ? x : "");
  return {
    protocol: typeof v.protocol === "number" ? v.protocol : null,
    version: text(v.version),
    browser: text(v.browser),
    platform: text(v.platform),
    headless: v.headless === true,
  };
}

function toToken(row: TokenRow): BridgeToken {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    lastConnectedAt: row.lastConnectedAt?.toISOString() ?? null,
    lastHello: helloOf(row.lastHello),
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listBridgeTokens(scope: WorkspaceScope): Promise<BridgeToken[]> {
  const rows = await scope.findMany(schema.bridgeTokens, {
    orderBy: desc(schema.bridgeTokens.createdAt),
  });
  return rows.map(toToken);
}

export async function createBridgeToken(
  scope: WorkspaceScope,
  userId: string,
  input: { name: string },
): Promise<{ token: string; item: BridgeToken }> {
  const token = BRIDGE_TOKEN_PREFIX + randomBytes(32).toString("base64url");
  const row = await scope.insert(schema.bridgeTokens, {
    userId,
    name: input.name.trim(),
    prefix: token.slice(0, BRIDGE_TOKEN_PREFIX.length + 6),
    tokenHash: hashToken(token),
  });
  return { token, item: toToken(row) };
}

export async function deleteBridgeToken(
  scope: WorkspaceScope,
  id: string,
  registry?: BridgeRegistry,
): Promise<boolean> {
  if (!(await scope.delete(schema.bridgeTokens, id))) throw new NotFoundError("Token not found");
  registry?.disconnectToken(id, "The token was revoked");
  return true;
}

export type BridgeIdentity = {
  tokenId: string;
  tokenName: string;
  workspaceId: string;
  workspaceName: string;
};

/** Looks a bridge token up by hash (before any workspace scope exists, like agent tokens). */
export async function resolveBridgeToken(
  db: Database,
  token: string | null | undefined,
): Promise<BridgeIdentity | null> {
  if (!token?.startsWith(BRIDGE_TOKEN_PREFIX)) return null;
  const [row] = await db
    .select({ token: schema.bridgeTokens, ws: schema.workspaces })
    .from(schema.bridgeTokens)
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.bridgeTokens.workspaceId))
    .where(eq(schema.bridgeTokens.tokenHash, hashToken(token)));
  if (!row) return null;
  return {
    tokenId: row.token.id,
    tokenName: row.token.name,
    workspaceId: row.ws.id,
    workspaceName: row.ws.name,
  };
}

/** Records what a bridge said about itself when it connected. */
export async function recordBridgeHello(
  db: Database,
  identity: BridgeIdentity,
  hello: BridgeHello,
) {
  await new WorkspaceScope(db, identity.workspaceId).update(schema.bridgeTokens, identity.tokenId, {
    lastConnectedAt: new Date(),
    lastHello: {
      protocol: hello.protocol,
      version: hello.version,
      browser: hello.browser,
      platform: hello.platform,
      headless: hello.headless,
    },
  });
}

/** How messages reach a bridge: the WebSocket peer in the web app, an in-memory pair in tests. */
export type BridgeTransport = {
  send(text: string): void;
  close(code?: number, reason?: string): void;
};

const DEFAULT_TIMEOUTS: Partial<Record<CommandOp, number>> = {
  open: 30_000,
  navigate: 60_000,
  screenshot: 20_000,
  storageState: 20_000,
};

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

/** One connected bridge. `command` sends a command and resolves with the bridge's result. */
export class BridgeConnection {
  readonly connectedAt = new Date();
  hello: BridgeHello | null = null;
  /** Latest page per browser session, from the bridge's events. */
  readonly pages = new Map<string, { url: string; title: string }>();
  private readonly pending = new Map<string, Pending>();
  private readonly listeners = new Set<(event: BridgeEvent) => void>();
  private seq = 0;
  private closed = false;
  private lastPong = Date.now();
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private readonly onHello?: (hello: BridgeHello) => void;

  constructor(
    readonly identity: BridgeIdentity,
    private readonly transport: BridgeTransport,
    opts: { heartbeatMs?: number; onHello?: (hello: BridgeHello) => void } = {},
  ) {
    this.onHello = opts.onHello;
    const every = opts.heartbeatMs ?? 25_000;
    if (every > 0) {
      this.heartbeat = setInterval(() => {
        if (Date.now() - this.lastPong > every * 3) {
          this.close("The bridge stopped answering");
          return;
        }
        this.post({ t: "ping", at: Date.now() });
      }, every);
      this.heartbeat.unref?.();
    }
  }

  get isOpen() {
    return !this.closed;
  }

  private post(message: HubMessage) {
    if (!this.closed) this.transport.send(JSON.stringify(message));
  }

  /** Greets the bridge once it's registered. */
  welcome() {
    this.post({
      t: "welcome",
      protocol: BRIDGE_PROTOCOL,
      workspace: this.identity.workspaceName,
      name: this.identity.tokenName,
    });
  }

  onEvent(listener: (event: BridgeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  command<O extends CommandOp>(cmd: CommandOf<O>, timeoutMs?: number): Promise<CommandResults[O]> {
    if (this.closed) {
      return Promise.reject(new BridgeError("The bridge disconnected", "closed"));
    }
    if (PROTOCOL_2_OPS.has(cmd.op) && (this.hello?.protocol ?? 1) < 2) {
      return Promise.reject(
        new BridgeError(
          "The connected bridge is too old for website capabilities: restart it with npx scrapbridge@latest",
          "invalid",
        ),
      );
    }
    const id = `c${++this.seq}`;
    const waitMs =
      timeoutMs ??
      ("timeoutMs" in cmd && typeof cmd.timeoutMs === "number"
        ? cmd.timeoutMs + 5_000
        : undefined) ??
      DEFAULT_TIMEOUTS[cmd.op] ??
      30_000;
    return new Promise<CommandResults[O]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BridgeError(`The bridge didn't answer "${cmd.op}" in time`, "timeout"));
      }, waitMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.post({ t: "cmd", id, cmd });
    });
  }

  /** Handles a message from the bridge. */
  receive(text: string) {
    const message = parseBridgeMessage(text);
    if (!message) return;
    switch (message.t) {
      case "hello":
        this.hello = message;
        this.onHello?.(message);
        break;
      case "pong":
        this.lastPong = Date.now();
        break;
      case "result": {
        const p = this.pending.get(message.id);
        if (!p) return;
        this.pending.delete(message.id);
        clearTimeout(p.timer);
        if (message.ok) p.resolve(message.data);
        else p.reject(new BridgeError(message.error, message.code));
        break;
      }
      case "event": {
        const e = message.event;
        if (e.kind === "page") this.pages.set(e.session, { url: e.url, title: e.title });
        if (e.kind === "closed") this.pages.delete(e.session);
        for (const l of this.listeners) l(e);
        break;
      }
    }
  }

  /** Ends the connection; pending commands fail. */
  close(reason = "The bridge disconnected") {
    if (this.closed) return;
    this.closed = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new BridgeError(reason, "closed"));
      this.pending.delete(id);
    }
    try {
      this.transport.close(1000, reason.slice(0, 120));
    } catch {
      // Already closed.
    }
  }
}

/** The live bridge per workspace. A new connection for a workspace replaces the old one. */
export class BridgeRegistry {
  private readonly byWorkspace = new Map<string, BridgeConnection>();

  connect(
    identity: BridgeIdentity,
    transport: BridgeTransport,
    opts: { heartbeatMs?: number; onHello?: (hello: BridgeHello) => void } = {},
  ): BridgeConnection {
    this.byWorkspace.get(identity.workspaceId)?.close("Another bridge connected");
    const conn = new BridgeConnection(identity, transport, opts);
    this.byWorkspace.set(identity.workspaceId, conn);
    conn.welcome();
    return conn;
  }

  disconnect(conn: BridgeConnection, reason?: string) {
    conn.close(reason);
    if (this.byWorkspace.get(conn.identity.workspaceId) === conn) {
      this.byWorkspace.delete(conn.identity.workspaceId);
    }
  }

  disconnectToken(tokenId: string, reason: string) {
    for (const conn of this.byWorkspace.values()) {
      if (conn.identity.tokenId === tokenId) this.disconnect(conn, reason);
    }
  }

  get(workspaceId: string): BridgeConnection | null {
    const conn = this.byWorkspace.get(workspaceId);
    return conn?.isOpen ? conn : null;
  }

  /** The workspace's bridge, or a clear error saying how to connect one. */
  require(workspaceId: string): BridgeConnection {
    const conn = this.get(workspaceId);
    if (!conn) {
      throw new ValidationError(
        "No bridge is connected to this workspace. Start one on your computer (Settings › Bridge).",
      );
    }
    return conn;
  }

  status(workspaceId: string): BridgeStatus {
    const conn = this.get(workspaceId);
    if (!conn) {
      return {
        connected: false,
        tokenId: null,
        tokenName: null,
        connectedAt: null,
        hello: null,
        sessions: [],
      };
    }
    return {
      connected: true,
      tokenId: conn.identity.tokenId,
      tokenName: conn.identity.tokenName,
      connectedAt: conn.connectedAt.toISOString(),
      hello: conn.hello
        ? {
            protocol: conn.hello.protocol,
            version: conn.hello.version,
            browser: conn.hello.browser,
            platform: conn.hello.platform,
            headless: conn.hello.headless,
          }
        : null,
      sessions: [...conn.pages].map(([session, p]) => ({ session, url: p.url, title: p.title })),
    };
  }
}
