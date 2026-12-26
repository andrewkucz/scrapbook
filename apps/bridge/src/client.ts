/**
 * The bridge's connection to the hub (ADR 0032): one outbound WebSocket, so nothing listens on
 * this computer. It authenticates with the bridge token, validates every command against the
 * protocol's closed set, runs it, and reconnects with backoff when the connection drops.
 */
import {
  BRIDGE_PATH,
  BRIDGE_PROTOCOL,
  BridgeError,
  type BridgeMessage,
  type Command,
  commandSchema,
  parseHubMessage,
} from "@scrapbook/sites/protocol";
import { describeTarget } from "@scrapbook/sites/definition";

import pkg from "../package.json" with { type: "json" };
import type { BrowserController } from "./controller";
import type { Logger } from "./log";

/** The published version (`scrapbridge` on npm), sent in the hello. */
export const BRIDGE_VERSION: string = pkg.version;

export type ClientOptions = {
  hub: string;
  token: string;
  controller: BrowserController;
  log: Logger;
  headless: boolean;
  /** Stop after the first connection ends instead of reconnecting (tests). */
  once?: boolean;
};

/** `https://host` → `wss://host/api/bridge/connect`. */
export function socketUrl(hub: string): string {
  const u = new URL(hub);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.pathname = BRIDGE_PATH;
  u.search = "";
  u.hash = "";
  return u.toString();
}

/** What a command does, for the terminal. Never includes typed values. */
export function describeCommand(cmd: Command): string {
  switch (cmd.op) {
    case "open":
      return `open ${cmd.session} (${cmd.domains.join(", ")}${cmd.storageState ? ", restoring a session" : ""})`;
    case "navigate":
      return `${cmd.session}: open ${new URL(cmd.url).origin}${new URL(cmd.url).pathname}`;
    case "click":
      return `${cmd.session}: click ${describeTarget(cmd.target)}`;
    case "fill":
      return `${cmd.session}: type into ${describeTarget(cmd.target)}`;
    case "fillSecret":
      return `${cmd.session}: type a credential into ${describeTarget(cmd.target)}`;
    case "press":
      return `${cmd.session}: press ${cmd.key}`;
    case "waitFor":
      return `${cmd.session}: wait (${cmd.timeoutMs}ms)`;
    case "storageState":
      return `${cmd.session}: hand the session to the hub`;
    case "select":
      return `${cmd.session}: choose an option in ${describeTarget(cmd.target)}`;
    case "extract":
      return `${cmd.session}: read ${cmd.fields.map((f) => f.name).join(", ")}${cmd.container ? ` from each ${cmd.container}` : ""}`;
    case "record":
      return `${cmd.session}: ${cmd.on ? "start recording the task (requests and your clicks)" : "stop recording"}`;
    case "capture":
      return `${cmd.session}: hand the recording to the hub (redacted)`;
    case "list":
      return "list sessions";
    default:
      return `${cmd.session}: ${cmd.op}`;
  }
}

/** Commands that are too chatty to log every time. */
const QUIET = new Set(["check", "screenshot", "snapshot", "network", "list"]);

/**
 * Validates and runs one command from the hub and returns the result message. Results lose the
 * session's typed secrets, except browser state, which goes to the hub as it is (it seals it).
 */
export async function answerCommand(
  controller: BrowserController,
  log: Logger,
  id: string,
  raw: unknown,
): Promise<BridgeMessage> {
  const parsed = commandSchema.safeParse(raw);
  if (!parsed.success) {
    log.warn(`Refused an invalid command: ${parsed.error.issues[0]?.message ?? "invalid"}`);
    return { t: "result", id, ok: false, error: "Invalid command", code: "invalid" };
  }
  const cmd = parsed.data;
  const started = Date.now();
  if (!QUIET.has(cmd.op)) log.info(describeCommand(cmd));
  const sessionId = "session" in cmd ? cmd.session : null;
  try {
    const data = await controller.run(cmd);
    const out =
      cmd.op === "storageState" || cmd.op === "screenshot"
        ? data
        : controller.scrub(sessionId, data);
    return { t: "result", id, ok: true, data: out };
  } catch (e) {
    const err = e instanceof BridgeError ? e : new BridgeError(String(e), "failed");
    log.warn(`${cmd.op} failed after ${Date.now() - started}ms: ${err.message}`);
    return { t: "result", id, ok: false, error: err.message, code: err.code };
  }
}

/** Connects and serves commands until `stop` is called (or, with `once`, the socket closes). */
export function runClient(opts: ClientOptions): { stop: () => void; done: Promise<void> } {
  let socket: WebSocket | null = null;
  let stopped = false;
  let attempt = 0;
  let wake: (() => void) | null = null;
  const url = socketUrl(opts.hub);
  const unsubscribe = opts.controller.onEvent((event) => send({ t: "event", event }));

  function send(message: BridgeMessage) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }

  async function hello() {
    let browser = "chromium";
    try {
      browser = await opts.controller.browserVersion();
    } catch (e) {
      opts.log.error(
        `The browser didn't start: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`,
      );
      opts.log.error("Download it with: npx scrapbridge@latest install-browser");
    }
    send({
      t: "hello",
      protocol: BRIDGE_PROTOCOL,
      version: BRIDGE_VERSION,
      browser,
      headless: opts.headless,
      platform: `${process.platform}-${process.arch}`,
    });
  }

  function connectOnce(): Promise<void> {
    return new Promise((resolve) => {
      let opened = false;
      const ws = new WebSocket(url, {
        headers: {
          Authorization: `Bearer ${opts.token}`,
          "User-Agent": `scrapbridge/${BRIDGE_VERSION}`,
        },
      } as unknown as string[]);
      socket = ws;
      ws.addEventListener("open", () => {
        opened = true;
        attempt = 0;
        void hello();
      });
      ws.addEventListener("message", (ev) => {
        const message = parseHubMessage(String(ev.data));
        if (!message) return;
        if (message.t === "ping") {
          send({ t: "pong", at: message.at });
        } else if (message.t === "welcome") {
          opts.log.info(
            `Connected to ${opts.hub} as "${message.name}" for the ${message.workspace} workspace`,
          );
          if (message.protocol !== BRIDGE_PROTOCOL) {
            opts.log.warn(
              `The hub speaks protocol ${message.protocol}, this bridge ${BRIDGE_PROTOCOL}: update it by running npx scrapbridge@latest`,
            );
          }
        } else if (message.t === "cmd") {
          void answerCommand(opts.controller, opts.log, message.id, message.cmd).then(send);
        }
      });
      ws.addEventListener("close", (ev) => {
        socket = null;
        if (opened) {
          opts.log.warn(`Disconnected${ev.reason ? `: ${ev.reason}` : ` (${ev.code})`}`);
        } else {
          opts.log.warn(
            `Couldn't connect to ${url}. Check the hub URL, and that the token hasn't been revoked (a new one: npx scrapbridge@latest pair).`,
          );
        }
        resolve();
      });
      ws.addEventListener("error", () => {
        // A close event follows with the details.
      });
    });
  }

  const done = (async () => {
    while (!stopped) {
      await connectOnce();
      if (stopped || opts.once) break;
      attempt++;
      const delay =
        Math.min(30_000, 1_000 * 2 ** Math.min(attempt - 1, 5)) * (0.75 + Math.random() / 2);
      opts.log.info(`Reconnecting in ${Math.round(delay / 1000)}s…`);
      await new Promise<void>((r) => {
        const timer = setTimeout(r, delay);
        wake = () => {
          clearTimeout(timer);
          r();
        };
      });
      wake = null;
    }
    unsubscribe();
  })();

  return {
    stop() {
      stopped = true;
      socket?.close(1000, "The bridge stopped");
      wake?.();
    },
    done,
  };
}
