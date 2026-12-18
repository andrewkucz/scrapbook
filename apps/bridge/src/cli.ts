#!/usr/bin/env node
/**
 * scrapbook-bridge: runs a browser on this computer for a Scrapbook workspace (ADR 0032).
 *
 *   pnpm bridge pair --hub https://scrapbook.example.com   (asks for the token, saves both)
 *   pnpm bridge                                            (connects and waits for work)
 *   pnpm bridge forget                                     (deletes the saved token)
 */
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import { BRIDGE_TOKEN_PREFIX } from "@scrapbook/sites/protocol";

import { BRIDGE_VERSION, runClient } from "./client";
import { BrowserController } from "./controller";
import { consoleLogger as log } from "./log";

type Config = { hub: string; token: string };

const CONFIG_DIR = process.env.SCRAPBOOK_BRIDGE_HOME ?? path.join(homedir(), ".scrapbook-bridge");
const CONFIG_FILE = path.join(CONFIG_DIR, "config.json");

const HELP = `scrapbook-bridge ${BRIDGE_VERSION}: a browser on this computer for Scrapbook

Usage:
  pair --hub <url> [--token <sbb_…>]   Save the hub and a bridge token (asks for the token)
  start (default)                       Connect and wait for work
  forget                                Delete the saved token

Options for start:
  --hub <url>          Hub URL (default: saved, or SCRAPBOOK_HUB)
  --token <token>      Bridge token (default: saved, or SCRAPBOOK_BRIDGE_TOKEN)
  --headless           Run the browser without windows (sign-ins that need you will wait)
  --allow-private      Let the hub open localhost and LAN addresses (development)
  --channel <name>     Use an installed browser: chrome, msedge

Create a token in Scrapbook under Settings › Bridge.`;

async function loadConfig(): Promise<Partial<Config>> {
  try {
    return JSON.parse(await readFile(CONFIG_FILE, "utf8")) as Partial<Config>;
  } catch {
    return {};
  }
}

async function saveConfig(config: Config) {
  await mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
  await writeFile(CONFIG_FILE, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await chmod(CONFIG_FILE, 0o600);
}

function checkHub(hub: string): string {
  let u: URL;
  try {
    u = new URL(hub);
  } catch {
    throw new Error(`Not a URL: ${hub}`);
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) {
    throw new Error("The hub must use https (http only for localhost)");
  }
  return u.origin;
}

function checkToken(token: string): string {
  const t = token.trim();
  if (!t.startsWith(BRIDGE_TOKEN_PREFIX)) {
    throw new Error(`That isn't a bridge token (they start with ${BRIDGE_TOKEN_PREFIX})`);
  }
  return t;
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      hub: { type: "string" },
      token: { type: "string" },
      headless: { type: "boolean", default: false },
      "allow-private": { type: "boolean", default: false },
      channel: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const command = positionals[0] ?? "start";
  if (values.help || command === "help") {
    console.log(HELP);
    return;
  }

  if (command === "forget") {
    await rm(CONFIG_FILE, { force: true });
    log.info(`Deleted ${CONFIG_FILE}`);
    return;
  }

  const saved = await loadConfig();

  if (command === "pair") {
    const hub = checkHub(values.hub ?? saved.hub ?? (await ask("Hub URL: ")));
    const token = checkToken(
      values.token ?? (await ask("Bridge token (from Settings › Bridge): ")),
    );
    await saveConfig({ hub, token });
    log.info(`Saved to ${CONFIG_FILE}. Start the bridge with: pnpm bridge`);
    return;
  }

  if (command !== "start") {
    console.error(`Unknown command "${command}"\n\n${HELP}`);
    process.exitCode = 2;
    return;
  }

  const hubValue = values.hub ?? process.env.SCRAPBOOK_HUB ?? saved.hub;
  const tokenValue = values.token ?? process.env.SCRAPBOOK_BRIDGE_TOKEN ?? saved.token;
  if (!hubValue || !tokenValue) {
    console.error("No hub or token yet. Pair first: pnpm bridge pair --hub <url>\n");
    console.error(HELP);
    process.exitCode = 2;
    return;
  }
  const hub = checkHub(hubValue);
  const token = checkToken(tokenValue);
  const controller = new BrowserController({
    headless: values.headless,
    allowPrivate: values["allow-private"],
    channel: values.channel,
  });

  log.info(`scrapbook-bridge ${BRIDGE_VERSION} → ${hub}`);
  log.info(
    "The hub can open your sites in this browser, within their domains only. It never sees what you type. Ctrl+C stops.",
  );
  if (values["allow-private"])
    log.warn("--allow-private: the hub may open localhost and LAN pages");

  const client = runClient({ hub, token, controller, log, headless: values.headless });
  let stopping = false;
  const stop = async () => {
    if (stopping) process.exit(1);
    stopping = true;
    log.info("Stopping…");
    client.stop();
    await controller.shutdown();
    await client.done;
    process.exit(0);
  };
  process.on("SIGINT", () => void stop());
  process.on("SIGTERM", () => void stop());
  await client.done;
}

main().catch((e: unknown) => {
  log.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
