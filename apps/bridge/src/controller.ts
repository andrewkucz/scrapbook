/**
 * Runs the hub's commands in a local Chromium (ADR 0032). Each browser session is an isolated
 * browser context with its own cookies; the hub opens it with the domains it may navigate to.
 *
 * The rules that keep the bridge from being a remote browser anyone can drive:
 * - Only the commands in `@scrapbook/sites/protocol` exist. Nothing the hub sends is evaluated.
 * - `navigate` stays inside the session's domains and refuses private and LAN hosts.
 * - `fillSecret` types only into a field whose frame is on the credential domains, checked on
 *   the element right before typing; typed secrets are scrubbed from everything reported.
 * - Snapshots never read field values, and reported URLs lose their query values.
 */
import { lookup } from "node:dns/promises";

import type { Browser, BrowserContext, ElementHandle, Locator, Page } from "playwright";
import { chromium, errors } from "playwright";

import {
  type CapturedAction,
  type CapturedExchange,
  type CapturedTarget,
  redactCapture,
} from "@scrapbook/sites/capture";
import type { PageCheck, Target } from "@scrapbook/sites/definition";
import { hostInDomains, isPrivateHost } from "@scrapbook/sites/domains";
import { stripUrl } from "@scrapbook/sites/outline";
import {
  BridgeError,
  type BridgeEvent,
  type CheckResult,
  type Command,
  type CommandOf,
  type CommandOp,
  type CommandResults,
} from "@scrapbook/sites/protocol";
import { scrubSecrets } from "@scrapbook/sites/redact";
import type { NetworkEntry, PageInfo, PageSnapshot, StorageState } from "@scrapbook/sites/snapshot";

import {
  EXTRACT_SCRIPT,
  RECORD_SCRIPT,
  SNAPSHOT_SCRIPT,
  TEXT_SCRIPT,
  USER_AGENT_SCRIPT,
} from "./page-scripts";

export type ControllerOptions = {
  headless: boolean;
  /** Allow the hub to open private and LAN hosts (local development and tests). */
  allowPrivate: boolean;
  /** A Chromium channel (`chrome`, `msedge`) instead of Playwright's bundled Chromium. */
  channel?: string;
  /** Resolves a host to its addresses (tests pass a fake). */
  resolve?: (host: string) => Promise<string[]>;
};

type Session = {
  id: string;
  context: BrowserContext;
  domains: string[];
  /** Values typed with `fillSecret`, scrubbed from everything this session reports. */
  secrets: Set<string>;
  network: NetworkEntry[];
  /** The page commands act on: the most recently opened one that's still open. */
  pages: Page[];
  /** Recording a task (protocol 2): same-site requests with bodies, and the person's actions. */
  recording: boolean;
  recorderInstalled: boolean;
  exchanges: CapturedExchange[];
  actions: CapturedAction[];
  /** Body reads still in flight; `capture` waits for them. */
  pendingBodies: Set<Promise<void>>;
};

const RECORD_LIMIT = 300;
const ACTION_LIMIT = 400;
const BODY_LIMIT = 64 * 1024;
const RECORD_RESOURCES = new Set(["fetch", "xhr", "document"]);
const TEXT_TYPES = /json|text|xml|javascript|graphql|x-www-form-urlencoded/i;

const NETWORK_LIMIT = 400;
const SKIP_RESOURCES = new Set(["image", "font", "stylesheet", "media", "texttrack", "manifest"]);
const DEFAULT_TIMEOUT = 15_000;
const VIEWPORT = { width: 1280, height: 860 };

const defaultResolve = async (host: string) =>
  (await lookup(host, { all: true })).map((a) => a.address);

export class BrowserController {
  private browser: Browser | null = null;
  private launching: Promise<Browser> | null = null;
  private readonly sessions = new Map<string, Session>();
  private readonly listeners = new Set<(event: BridgeEvent) => void>();

  constructor(private readonly opts: ControllerOptions) {}

  onEvent(listener: (event: BridgeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: BridgeEvent) {
    for (const l of this.listeners) l(event);
  }

  /** Starts the browser (once); a browser that was quit is started again on the next use. */
  async launch(): Promise<Browser> {
    if (this.browser?.isConnected()) return this.browser;
    // Playwright's full Chromium even when headless ("new" headless mode): it's what sites see as
    // a normal browser, and it spares downloading the separate headless shell.
    this.launching ??= chromium
      .launch({ headless: this.opts.headless, channel: this.opts.channel ?? "chromium" })
      .then((browser) => {
        this.browser = browser;
        browser.on("disconnected", () => {
          this.browser = null;
          for (const id of Array.from(this.sessions.keys())) this.forget(id);
        });
        return browser;
      })
      .finally(() => {
        this.launching = null;
      });
    return this.launching;
  }

  async browserVersion(): Promise<string> {
    const browser = await this.launch();
    return `${this.opts.channel ?? "chromium"} ${browser.version()}`;
  }

  async shutdown() {
    for (const s of this.sessions.values()) await s.context.close().catch(() => {});
    this.sessions.clear();
    await this.browser?.close().catch(() => {});
  }

  /** Runs one command. Errors are `BridgeError`s with a code the hub can act on. */
  async run(cmd: Command): Promise<unknown> {
    try {
      return await this.dispatch(cmd);
    } catch (e) {
      throw this.toBridgeError(e, "session" in cmd ? cmd.session : null);
    }
  }

  /** Scrubs a session's secrets out of a result before it leaves the bridge. */
  scrub(sessionId: string | null, value: unknown): unknown {
    const secrets = sessionId ? this.sessions.get(sessionId)?.secrets : null;
    if (!secrets?.size) return value;
    return JSON.parse(scrubSecrets(JSON.stringify(value), secrets));
  }

  private toBridgeError(e: unknown, sessionId: string | null): BridgeError {
    if (e instanceof BridgeError) return e;
    const raw = e instanceof Error ? e.message : String(e);
    // Playwright messages carry call logs; the first line is what matters.
    const first = raw.split("\n")[0]!.slice(0, 400);
    const secrets = sessionId ? this.sessions.get(sessionId)?.secrets : null;
    const message = secrets?.size ? scrubSecrets(first, secrets) : first;
    if (e instanceof errors.TimeoutError) return new BridgeError(message, "timeout");
    if (
      /Target (page, context or browser )?(has been )?closed|Browser has been closed/i.test(raw)
    ) {
      return new BridgeError("The browser window was closed", "closed");
    }
    return new BridgeError(message, "failed");
  }

  private async dispatch(cmd: Command): Promise<CommandResults[CommandOp]> {
    switch (cmd.op) {
      case "open":
        return this.open(cmd);
      case "close":
        await this.close(cmd.session);
        return {};
      case "list":
        return {
          sessions: [...this.sessions.values()].map((s) => {
            const page = this.livePage(s);
            return { session: s.id, url: page ? stripUrl(page.url()) : "", title: "" };
          }),
        };
      default:
        return this.inSession(cmd);
    }
  }

  private async open(cmd: CommandOf<"open">): Promise<CommandResults["open"]> {
    await this.close(cmd.session);
    const browser = await this.launch();
    const context = await browser.newContext({
      viewport: VIEWPORT,
      userAgent: cmd.userAgent ?? undefined,
      // What this bridge captured at an earlier sign-in, kept sealed by the hub.
      storageState: cmd.storageState ?? undefined,
    });
    const session: Session = {
      id: cmd.session,
      context,
      domains: cmd.domains,
      secrets: new Set(),
      network: [],
      pages: [],
      recording: false,
      recorderInstalled: false,
      exchanges: [],
      actions: [],
      pendingBodies: new Set(),
    };
    this.sessions.set(cmd.session, session);
    context.on("page", (page) => this.track(session, page));
    context.on("close", () => {
      if (this.sessions.get(session.id) === session) this.forget(session.id);
    });
    context.on("response", (response) => {
      const request = response.request();
      this.record(session, {
        method: request.method(),
        url: request.url(),
        status: response.status(),
        resourceType: request.resourceType(),
        requestHeaders: Object.keys(request.headers()),
        contentType: response.headers()["content-type"] ?? null,
        redirectedFrom: request.redirectedFrom()?.url() ?? null,
        at: Date.now(),
      });
      if (session.recording) this.recordExchange(session, response);
    });
    context.on("requestfailed", (request) => {
      this.record(session, {
        method: request.method(),
        url: request.url(),
        status: null,
        resourceType: request.resourceType(),
        requestHeaders: Object.keys(request.headers()),
        contentType: null,
        redirectedFrom: request.redirectedFrom()?.url() ?? null,
        at: Date.now(),
      });
    });
    const page = await context.newPage();
    this.track(session, page);
    const userAgent = (await page.evaluate(USER_AGENT_SCRIPT)) as string;
    return { userAgent };
  }

  private record(session: Session, entry: NetworkEntry) {
    if (SKIP_RESOURCES.has(entry.resourceType)) return;
    session.network.push({
      ...entry,
      url: stripUrl(entry.url),
      redirectedFrom: entry.redirectedFrom ? stripUrl(entry.redirectedFrom) : null,
    });
    if (session.network.length > NETWORK_LIMIT)
      session.network.splice(0, session.network.length - NETWORK_LIMIT);
  }

  /** Keeps a same-site request with its bodies while a task is recorded (ADR 0035). */
  private recordExchange(session: Session, response: import("playwright").Response) {
    const request = response.request();
    if (!RECORD_RESOURCES.has(request.resourceType())) return;
    if (session.exchanges.length >= RECORD_LIMIT) return;
    const host = hostOf(request.url());
    if (!host || !hostInDomains(host, session.domains)) return;
    const status = response.status();
    if (status >= 300 && status < 400) return;
    const contentType = response.headers()["content-type"] ?? null;
    const read = (async () => {
      const headers = await request.allHeaders().catch(() => request.headers());
      let responseBody: string | null = null;
      let truncated = false;
      if (contentType && TEXT_TYPES.test(contentType)) {
        const buf = await response.body().catch(() => null);
        if (buf) {
          truncated = buf.length > BODY_LIMIT;
          responseBody = buf.subarray(0, BODY_LIMIT).toString("utf8");
        }
      }
      const postData = request.postData();
      session.exchanges.push({
        method: request.method(),
        url: request.url(),
        status,
        resourceType: request.resourceType(),
        contentType,
        // Sensitive ones are dropped by the redaction in `capture`.
        requestHeaders: Object.fromEntries(
          Object.entries(headers).filter(([k]) => !k.startsWith(":")),
        ),
        droppedHeaders: [],
        requestBody: postData ? postData.slice(0, BODY_LIMIT) : null,
        responseBody,
        truncated,
        at: Date.now(),
      });
    })().catch(() => {});
    session.pendingBodies.add(read);
    void read.finally(() => session.pendingBodies.delete(read));
  }

  private async startRecording(session: Session) {
    session.recording = true;
    if (session.recorderInstalled) return;
    session.recorderInstalled = true;
    // Pages report the person's actions through this binding; only while recording.
    await session.context.exposeBinding("__scrapbookRecord", (source, payload: unknown) => {
      if (!session.recording || session.actions.length >= ACTION_LIMIT) return;
      const action = toAction(payload, source.page?.url() ?? "");
      if (action) session.actions.push(action);
    });
    await session.context.addInitScript(RECORD_SCRIPT);
    for (const p of session.pages) {
      if (!p.isClosed()) await p.evaluate(RECORD_SCRIPT).catch(() => {});
    }
  }

  private async capture(session: Session, clear: boolean) {
    await Promise.allSettled(session.pendingBodies);
    // Cookie values and typed secrets never leave the bridge inside a capture.
    const cookies = await session.context.cookies().catch(() => []);
    const capture = redactCapture(
      { exchanges: [...session.exchanges], actions: [...session.actions] },
      [...session.secrets, ...cookies.map((c) => c.value)],
    );
    if (clear) {
      session.exchanges = [];
      session.actions = [];
    }
    return capture;
  }

  private track(session: Session, page: Page) {
    if (session.pages.includes(page)) return;
    session.pages.push(page);
    page.on("close", () => {
      session.pages = session.pages.filter((p) => p !== page);
      if (!session.pages.length) {
        // The person closed the window: the session ends with it.
        void this.close(session.id);
      }
    });
    page.on("framenavigated", (frame) => {
      if (frame !== page.mainFrame()) return;
      if (session.recording && session.actions.length < ACTION_LIMIT) {
        session.actions.push({
          kind: "navigate",
          url: frame.url(),
          target: null,
          value: null,
          key: null,
          at: Date.now(),
        });
      }
      void page
        .title()
        .catch(() => "")
        .then((title) => {
          if (this.livePage(session) !== page) return;
          this.emit({
            kind: "page",
            session: session.id,
            url: this.scrubText(session, stripUrl(page.url())),
            title: this.scrubText(session, title),
          });
        });
    });
  }

  private scrubText(session: Session, text: string) {
    return session.secrets.size ? scrubSecrets(text, session.secrets) : text;
  }

  private livePage(session: Session): Page | null {
    for (let i = session.pages.length - 1; i >= 0; i--) {
      const p = session.pages[i]!;
      if (!p.isClosed()) return p;
    }
    return null;
  }

  private forget(id: string) {
    if (this.sessions.delete(id)) this.emit({ kind: "closed", session: id });
  }

  private async close(id: string) {
    const session = this.sessions.get(id);
    if (!session) return;
    this.forget(id);
    await session.context.close().catch(() => {});
  }

  private require(id: string): { session: Session; page: Page } {
    const session = this.sessions.get(id);
    if (!session) throw new BridgeError(`No browser session "${id}"`, "no_session");
    const page = this.livePage(session);
    if (!page) throw new BridgeError("The browser window was closed", "closed");
    return { session, page };
  }

  private async info(page: Page): Promise<PageInfo> {
    return { url: stripUrl(page.url()), title: await page.title().catch(() => "") };
  }

  private locator(page: Page, target: Target): Locator {
    if ("css" in target) return page.locator(target.css).first();
    if ("role" in target) {
      return page.getByRole(target.role, target.name ? { name: target.name } : {}).first();
    }
    if ("label" in target) return page.getByLabel(target.label).first();
    if ("placeholder" in target) return page.getByPlaceholder(target.placeholder).first();
    return page.getByText(target.text).first();
  }

  /** Lets a click or key press start its navigation, without waiting for slow pages. */
  private async settle(page: Page) {
    await page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => {});
  }

  private async checkNavigation(session: Session, url: string) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new BridgeError("Not a URL", "invalid");
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") {
      throw new BridgeError("Only http and https pages can be opened", "domain");
    }
    if (!hostInDomains(u.hostname, session.domains)) {
      throw new BridgeError(
        `${u.hostname} is outside this session's domains (${session.domains.join(", ")})`,
        "domain",
      );
    }
    if (this.opts.allowPrivate) return;
    if (isPrivateHost(u.hostname)) {
      throw new BridgeError(
        `${u.hostname} is a private address; start the bridge with --allow-private to open it`,
        "private",
      );
    }
    // A public name can still point at the home network.
    const addresses = await (this.opts.resolve ?? defaultResolve)(u.hostname).catch(() => []);
    const inside = addresses.find((a) => isPrivateHost(a));
    if (inside) {
      throw new BridgeError(`${u.hostname} points at a private address (${inside})`, "private");
    }
  }

  private async inSession(
    cmd: Exclude<Command, { op: "open" | "close" | "list" }>,
  ): Promise<CommandResults[CommandOp]> {
    const { session, page } = this.require(cmd.session);
    const timeout = "timeoutMs" in cmd && cmd.timeoutMs ? cmd.timeoutMs : DEFAULT_TIMEOUT;
    switch (cmd.op) {
      case "navigate": {
        await this.checkNavigation(session, cmd.url);
        const response = await page.goto(cmd.url, {
          waitUntil: "domcontentloaded",
          timeout: cmd.timeoutMs ?? 45_000,
        });
        await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => {});
        return { ...(await this.info(page)), status: response?.status() ?? null };
      }
      case "snapshot": {
        const snap = (await page.evaluate(SNAPSHOT_SCRIPT)) as PageSnapshot;
        return {
          ...snap,
          url: stripUrl(snap.url),
          links: snap.links.map((l) => ({ ...l, href: stripUrl(l.href) })),
          forms: snap.forms.map((f) => ({ ...f, action: f.action ? stripUrl(f.action) : null })),
        };
      }
      case "screenshot": {
        const image = await page.screenshot({ type: "jpeg", quality: 60, timeout: 15_000 });
        return {
          image: `data:image/jpeg;base64,${image.toString("base64")}`,
          url: stripUrl(page.url()),
        };
      }
      case "click":
        await this.locator(page, cmd.target).click({ timeout });
        await this.settle(page);
        return this.info(this.livePage(session) ?? page);
      case "fill":
        await this.locator(page, cmd.target).fill(cmd.value, { timeout });
        return this.info(page);
      case "fillSecret":
        await this.fillSecret(session, page, cmd, timeout);
        return this.info(page);
      case "press":
        if (cmd.target) await this.locator(page, cmd.target).press(cmd.key, { timeout });
        else await page.keyboard.press(cmd.key);
        await this.settle(page);
        return this.info(this.livePage(session) ?? page);
      case "waitFor": {
        const deadline = Date.now() + cmd.timeoutMs;
        if (cmd.target) {
          await this.locator(page, cmd.target).waitFor({
            state: "visible",
            timeout: cmd.timeoutMs,
          });
        }
        if (cmd.urlIncludes) {
          const part = cmd.urlIncludes;
          await page.waitForURL((u) => u.href.includes(part), {
            timeout: Math.max(100, deadline - Date.now()),
            waitUntil: "commit",
          });
        }
        return this.info(page);
      }
      case "check":
        return this.check(session, page, cmd.check);
      case "storageState": {
        const state = (await session.context.storageState({
          indexedDB: cmd.indexedDB ?? false,
        })) as StorageState;
        const userAgent = (await page.evaluate(USER_AGENT_SCRIPT)) as string;
        return { state, userAgent };
      }
      case "network": {
        const entries = [...session.network];
        if (cmd.clear) session.network = [];
        return { entries };
      }
      case "focus":
        await page.bringToFront();
        return {};
      case "select":
        await this.locator(page, cmd.target).selectOption(cmd.value, { timeout });
        await this.settle(page);
        return this.info(this.livePage(session) ?? page);
      case "extract": {
        if (cmd.container) {
          await page
            .locator(cmd.container)
            .first()
            .waitFor({ state: "attached", timeout })
            .catch(() => {});
        }
        const args = {
          container: cmd.container ?? null,
          fields: cmd.fields,
          limit: cmd.limit ?? 100,
        };
        // A fixed script, called with the validated selectors as a JSON literal.
        const items = (await page.evaluate(`${EXTRACT_SCRIPT}(${JSON.stringify(args)})`)) as Record<
          string,
          string | null
        >[];
        return { items, url: stripUrl(page.url()) };
      }
      case "record":
        if (cmd.on) await this.startRecording(session);
        else session.recording = false;
        return { recording: session.recording };
      case "capture":
        return {
          capture: await this.capture(session, cmd.clear ?? false),
          url: stripUrl(page.url()),
        };
    }
  }

  private async fillSecret(
    session: Session,
    page: Page,
    cmd: CommandOf<"fillSecret">,
    timeout: number,
  ) {
    const locator = this.locator(page, cmd.target);
    await locator.waitFor({ state: "visible", timeout });
    const handle = (await locator.elementHandle({ timeout })) as ElementHandle<HTMLElement> | null;
    if (!handle) throw new BridgeError("The field disappeared", "not_found");
    try {
      // Checked on the element itself, right before typing: its frame must be on the credential
      // domains, and the window it sits in on the session's.
      const frame = await handle.ownerFrame();
      const frameHost = frame ? hostOf(frame.url()) : null;
      if (!frameHost || !hostInDomains(frameHost, cmd.domains)) {
        throw new BridgeError(
          `The field is on ${frameHost ?? "an unknown page"}, not on ${cmd.domains.join(", ")}`,
          "domain",
        );
      }
      const top = hostOf(page.url());
      if (!top || !hostInDomains(top, session.domains)) {
        throw new BridgeError(
          `The window is on ${top ?? "an unknown page"}, outside the site`,
          "domain",
        );
      }
      session.secrets.add(cmd.value);
      // A stale handle (the frame navigated since the check) fails instead of typing elsewhere.
      await handle.fill(cmd.value, { timeout });
    } finally {
      await handle.dispose().catch(() => {});
    }
  }

  private async check(session: Session, page: Page, check: PageCheck): Promise<CheckResult> {
    const url = page.url();
    const failures: string[] = [];
    for (const part of check.urlExcludes ?? []) {
      if (url.includes(part)) failures.push(`The URL contains "${part}"`);
    }
    if (check.urlIncludes && !url.includes(check.urlIncludes)) {
      failures.push(`The URL doesn't contain "${check.urlIncludes}"`);
    }
    if (check.selector) {
      const count = await page
        .locator(check.selector)
        .count()
        .catch(() => 0);
      if (!count) failures.push(`Nothing matches ${check.selector}`);
    }
    if (check.pattern) {
      const text = ((await page.evaluate(TEXT_SCRIPT).catch(() => "")) as string) ?? "";
      if (!new RegExp(check.pattern, "i").test(text))
        failures.push(`The page doesn't match /${check.pattern}/`);
    }
    if (check.cookie) {
      const cookies = await session.context.cookies().catch(() => []);
      if (!cookies.some((c) => c.name === check.cookie))
        failures.push(`No "${check.cookie}" cookie`);
    }
    return { ok: failures.length === 0, failures, url: stripUrl(url) };
  }
}

const text = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : null);

function toTarget(v: unknown): CapturedTarget | null {
  if (!v || typeof v !== "object") return null;
  const t = v as Record<string, unknown>;
  const css = text(t.css, 500);
  if (!css) return null;
  return {
    css,
    role: text(t.role, 40),
    name: text(t.name, 200),
    label: text(t.label, 200),
    text: text(t.text, 200),
  };
}

/** A page's report of an action, checked: pages can call the binding with anything. */
function toAction(payload: unknown, url: string): CapturedAction | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  const kind = p.kind;
  if (kind !== "click" && kind !== "fill" && kind !== "select" && kind !== "press") return null;
  return {
    kind,
    url,
    target: toTarget(p.target),
    value: kind === "fill" || kind === "select" ? text(p.value, 200) : null,
    key: kind === "press" ? text(p.key, 20) : null,
    at: Date.now(),
  };
}

function hostOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.hostname : null;
  } catch {
    return null;
  }
}
