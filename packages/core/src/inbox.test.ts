/**
 * Phase 3 acceptance: a shared link lands in the right place, or sits in triage needing one
 * tap. Every outside call (short links, pages, oEmbed, the LLM, the destination's API) is
 * answered by fakes; nothing here touches the network.
 */
import { readFileSync } from "node:fs";

import { schema } from "@scrapbook/db";
import { createTestDb } from "@scrapbook/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { createAccount } from "./accounts";
import { buildClassifyPrompt, parseChoice } from "./classifier";
import { createConnector } from "./connectors";
import { createDestination, getRun } from "./destinations";
import { ConflictError } from "./errors";
import {
  type InboxDeps,
  captureInboxItem,
  decideInboxItem,
  getInboxItem,
  inboxStats,
  listDecisions,
  listInbox,
  moveInboxItem,
  reprocessInboxItem,
} from "./inbox";
import { getRecord } from "./records";
import { addStarterRoutes, createRoute, listRoutes, routeTree, updateRoute } from "./routes";
import { createRule, evaluateRules, listRules, ruleContext, testRules } from "./rules";
import { WorkspaceScope } from "./scope";
import { SecretBox } from "./secrets";
import { createTestUser } from "./test-helpers";
import { createType } from "./types";
import { type Workspace, createWorkspace, updateWorkspace } from "./workspaces";

const db = createTestDb();
const box = new SecretBox(Buffer.alloc(32, 3).toString("base64"));
afterAll(() => db.$client.end());

const recitreeSpec = JSON.parse(
  readFileSync(
    new URL("../../connectors/src/fixtures/recitree-openapi.json", import.meta.url),
    "utf8",
  ),
) as Record<string, unknown>;
const llmFixture = JSON.parse(
  readFileSync(new URL("./fixtures/openrouter-classify.json", import.meta.url), "utf8"),
) as { choices: { message: { content: string } }[] };

// ---------- Fakes ----------

const TIKTOK_SHORT = "https://vm.tiktok.com/ZMabc123/";
const TIKTOK_VIDEO = "https://www.tiktok.com/@cook/video/7312345678901234567?_r=1&_t=8xyz";
const TIKTOK_CLEAN = "https://tiktok.com/@cook/video/7312345678901234567";

const html = (head: string) =>
  new Response(`<!doctype html><html><head>${head}</head><body></body></html>`, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The web as the inbox sees it: short links, pages and oEmbed. */
function fakeWeb() {
  const calls: string[] = [];
  const fetch = async (input: string) => {
    calls.push(input);
    if (input === TIKTOK_SHORT) {
      return new Response(null, { status: 301, headers: { location: TIKTOK_VIDEO } });
    }
    if (input.startsWith("https://www.tiktok.com/oembed")) {
      return json({
        title: "Crispy rice salad in 10 minutes 🥗 #recipe #easydinner",
        author_name: "cook",
        provider_name: "TikTok",
      });
    }
    if (input.startsWith("https://tiktok.com/")) return new Response("blocked", { status: 403 });
    if (input.startsWith("https://imdb.com/title/")) {
      return html(
        `<meta property="og:title" content="Some Series (TV Series 2024– )"><meta property="og:type" content="video.tv_show">`,
      );
    }
    if (input.startsWith("https://goodreads.com/")) {
      return html(
        `<meta property="og:title" content="A Novel"><meta property="og:image" content="https://img.example/cover.jpg">`,
      );
    }
    return html(`<title>Page at ${input}</title>`);
  };
  return { fetch, calls };
}

/** An LLM that answers from a queue; records every request body. */
function fakeLlm() {
  const answers: { route: string; confidence: number; reason?: string }[] = [];
  const requests: Record<string, any>[] = [];
  const fetch = async (_input: string, init?: RequestInit) => {
    requests.push(JSON.parse(init?.body as string));
    const answer = answers.shift() ?? { route: "nope", confidence: 0 };
    const body = structuredClone(llmFixture);
    body.choices[0]!.message.content = JSON.stringify({ reason: "Looks right.", ...answer });
    return json(body);
  };
  return { fetch, answers, requests };
}

/** The destination's API: answers from a queue of statuses. */
function fakeApi() {
  const calls: { url: string; body: unknown }[] = [];
  const statuses: number[] = [];
  let n = 1;
  const fetch = (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    calls.push({
      url: input instanceof Request ? input.url : String(input as string | URL),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const status = statuses.shift() ?? 201;
    return json(
      status < 300 ? { id: `r${n++}` } : { message: "Not something we can import" },
      status,
    );
  }) as typeof globalThis.fetch;
  return { fetch, calls, statuses };
}

// ---------- Setup ----------

type Ctx = { ws: Workspace; scope: WorkspaceScope; ownerId: string };

async function newWorkspace(key: string, ownerId?: string): Promise<Ctx> {
  const owner = ownerId ?? (await createTestUser(db)).id;
  const ws = await createWorkspace(db, owner, { key, name: key });
  return { ws, scope: new WorkspaceScope(db, ws.id), ownerId: owner };
}

describe("rules", () => {
  it("routes, narrows, intersects and expands groups to leaves", async () => {
    const c = await newWorkspace("rules_unit");
    await addStarterRoutes(c.scope);
    const routes = await listRoutes(c.scope);
    const id = (key: string) => routes.find((r) => r.key === key)!.id;
    const tree = routeTree(await c.scope.findMany(schema.routes));
    const rules = await c.scope.findMany(schema.rules);
    const ctx = (url: string, signals: Record<string, unknown> = {}) =>
      ruleContext({ url, text: null, source: {}, signals });

    const tiktok = await evaluateRules(rules, tree, ctx(TIKTOK_CLEAN));
    expect(tiktok.routeId).toBeNull();
    expect(tiktok.candidates).toEqual(["recipe", "restaurant", "book", "tv_show", "movie"].map(id));

    const imdb = await evaluateRules(rules, tree, ctx("https://imdb.com/title/tt0903747"));
    expect(imdb.candidates).toEqual([id("tv_show"), id("movie")]);
    expect(imdb.routeId).toBeNull();

    const goodreads = await evaluateRules(rules, tree, ctx("https://goodreads.com/book/show/1"));
    expect(goodreads.routeId).toBe(id("book"));

    const maps = await evaluateRules(rules, tree, ctx("https://google.com/maps/place/x"));
    expect(maps.routeId).toBe(id("restaurant"));

    // A second narrow intersects; a single leaf left counts as decided.
    await createRule(c.scope, {
      name: "Movie pages",
      priority: 200,
      condition: `signals.ogType = "video.movie"`,
      outcome: { kind: "narrow", routeIds: [id("movie"), id("book")] },
    });
    const narrowed = await evaluateRules(
      await c.scope.findMany(schema.rules),
      tree,
      ctx("https://imdb.com/title/tt1", { ogType: "video.movie" }),
    );
    expect(narrowed).toMatchObject({ routeId: id("movie"), candidates: [id("movie")] });

    // Unrelated URLs keep every leaf; broken conditions never match.
    await createRule(c.scope, {
      name: "Broken at runtime",
      priority: 0,
      condition: `$number("x")`,
      outcome: { kind: "route", routeId: id("book") },
    });
    const plain = await evaluateRules(
      await c.scope.findMany(schema.rules),
      tree,
      ctx("https://example.com"),
    );
    expect(plain.candidates).toHaveLength(5);
    expect(plain.routeId).toBeNull();

    const test = await testRules(c.scope, ctx("https://goodreads.com/x"), `host = "goodreads.com"`);
    expect(test).toMatchObject({ matched: true, error: null, outcome: { routeId: id("book") } });
    expect((await testRules(c.scope, ctx("https://a.b"), `host = `)).error).toBeTruthy();
  });

  it("is idempotent when adding the starter set", async () => {
    const c = await newWorkspace("rules_starter");
    expect(await addStarterRoutes(c.scope)).toEqual({ routes: 6, rules: 4 });
    expect(await addStarterRoutes(c.scope)).toEqual({ routes: 0, rules: 0 });
    const routes = await listRoutes(c.scope);
    expect(routes.find((r) => r.key === "movie")).toMatchObject({
      path: ["Media", "Movie"],
      isGroup: false,
    });
    expect(routes.find((r) => r.key === "media")!.isGroup).toBe(true);
  });
});

describe("the classifier prompt", () => {
  it("lists the item, signals, candidate routes and past choices", () => {
    const prompt = buildClassifyPrompt({
      url: "https://example.com/x",
      text: null,
      signals: { title: "A thing", jsonLdTypes: ["Thing"], errors: [{ source: "x" }] },
      candidates: [{ key: "a", path: ["Group", "A"], description: "Things", examples: ["e1"] }],
      history: [{ item: "Old thing — https://example.com/old", path: ["Group", "A"] }],
    });
    expect(prompt).toContain("- URL: https://example.com/x");
    expect(prompt).toContain('- jsonLdTypes: ["Thing"]');
    expect(prompt).not.toContain("errors");
    expect(prompt).toContain("- a: Group › A");
    expect(prompt).toContain("Old thing — https://example.com/old → Group › A");
  });

  it("only accepts a candidate key", () => {
    expect(parseChoice(`{"route":"a","confidence":1.4,"reason":"r"}`, ["a"])).toEqual({
      key: "a",
      confidence: 1,
      reason: "r",
    });
    expect(
      parseChoice('```json\n{"route":"a","confidence":0.5,"reason":""}\n```', ["a"]),
    ).toMatchObject({ key: "a" });
    expect(parseChoice(`{"route":"z","confidence":1}`, ["a"])).toBeNull();
    expect(parseChoice("not json", ["a"])).toBeNull();
  });
});

describe("the inbox", () => {
  let c: Ctx;
  let other: Ctx;
  const web = fakeWeb();
  const llm = fakeLlm();
  const api = fakeApi();
  const deps: InboxDeps = {
    box,
    fetch: api.fetch,
    webFetch: web.fetch,
    llm: { apiKey: "test-key", model: "test/model", fetch: llm.fetch },
  };
  let route: Record<string, string>;
  let destinationId: string;

  beforeAll(async () => {
    c = await newWorkspace("inbox_main");
    other = await newWorkspace("inbox_other", c.ownerId);
    await addStarterRoutes(c.scope);
    route = Object.fromEntries((await listRoutes(c.scope)).map((r) => [r.key, r.id]));

    // Recipe → send the URL to a recipe app (no approval needed).
    await createConnector(c.scope, { name: "Recitree", spec: recitreeSpec });
    const account = await createAccount(c.scope, box, {
      provider: "recitree",
      label: "Mine",
      credential: { type: "apiKey", in: "header", name: "x-api-key", value: "k-1234" },
    });
    destinationId = (
      await createDestination(c.scope, {
        name: "Import into Recitree",
        actionId: "openapi:recitree:recipes.importUrl",
        accountId: account.id,
        mapping: `{"url": url}`,
        requireApproval: false,
      })
    ).id;
    const r = (await listRoutes(c.scope)).find((x) => x.key === "recipe")!;
    await updateRoute(c.scope, r.id, { ...r, destinationId });

    // Book → a typed record, mapped automatically.
    const type = await createType(c.scope, c.ws, {
      name: "Reading list",
      fields: [
        { key: "title", name: "Title", kind: "text", options: {} },
        { key: "link", name: "Link", kind: "url", options: {} },
        { key: "cover", name: "Cover", kind: "image", options: {} },
      ],
    });
    const b = (await listRoutes(c.scope)).find((x) => x.key === "book")!;
    await updateRoute(c.scope, b.id, { ...b, typeId: type.id });

    // The other workspace claims example.org.
    const otherRoute = await createRoute(other.scope, { label: "Work links" });
    await createRule(other.scope, {
      name: "Work site",
      condition: `host = "example.org"`,
      outcome: { kind: "route", routeId: otherRoute.id },
    });
  });

  beforeEach(() => {
    llm.answers.length = 0;
    llm.requests.length = 0;
  });

  it("files a shared short video link via the LLM and sends it to the destination", async () => {
    llm.answers.push({ route: "recipe", confidence: 0.92 });
    const item = await captureInboxItem(
      c.scope,
      { text: `Look at this! ${TIKTOK_SHORT}`, source: { kind: "share", app: "TikTok" } },
      deps,
    );
    expect(item).toMatchObject({
      status: "done",
      url: TIKTOK_SHORT,
      normalizedUrl: TIKTOK_CLEAN,
      host: "tiktok.com",
      routeId: route.recipe,
      recordId: null,
      source: { kind: "share", app: "TikTok" },
      suggestion: { routeId: route.recipe, confidence: 0.92, decidedBy: "llm" },
    });
    expect(item.signals).toMatchObject({
      caption: "Crispy rice salad in 10 minutes 🥗 #recipe #easydinner",
      provider: "TikTok",
      resolvedUrl: TIKTOK_VIDEO,
    });

    // The LLM only saw the rule's candidates, and never the page HTML.
    const req = llm.requests[0]!;
    expect(req.response_format.json_schema.schema.properties.route.enum).toEqual([
      "recipe",
      "restaurant",
      "book",
      "tv_show",
      "movie",
    ]);
    expect(req.provider).toEqual({ require_parameters: true });
    expect(req).not.toHaveProperty("temperature");
    expect(req.messages[1].content).toContain("#easydinner");

    const run = await getRun(c.scope, item.runId!);
    expect(run).toMatchObject({ status: "succeeded", trigger: { kind: "url", url: TIKTOK_CLEAN } });
    expect(api.calls.at(-1)!.body).toEqual({ url: TIKTOK_CLEAN });

    const [decision] = (await listDecisions(c.scope, { inboxItemId: item.id })).items;
    expect(decision).toMatchObject({
      decidedBy: "llm",
      model: "test/model",
      finalLabel: "Recipe",
      suggestion: { routeLabel: "Recipe", confidence: 0.92 },
    });
    expect(decision!.candidates).toHaveLength(5);
    const [call] = await c.scope.findMany(schema.aiCalls);
    expect(call).toMatchObject({ purpose: "classify", model: "test/model", error: null });
  });

  it("leaves a show-or-film page in triage when the LLM isn't sure, then files it in one tap", async () => {
    llm.answers.push({ route: "tv_show", confidence: 0.45 });
    const item = await captureInboxItem(
      c.scope,
      { url: "https://www.imdb.com/title/tt0903747/?ref_=nv_sr_srsg_0" },
      deps,
    );
    expect(item).toMatchObject({
      status: "triage",
      normalizedUrl: "https://imdb.com/title/tt0903747",
      candidates: [route.tv_show, route.movie],
      suggestion: { routeId: route.tv_show, confidence: 0.45, decidedBy: "llm" },
    });
    expect(item.signals.ogType).toBe("video.tv_show");
    expect(llm.requests[0]!.response_format.json_schema.schema.properties.route.enum).toEqual([
      "tv_show",
      "movie",
    ]);

    const done = await decideInboxItem(
      c.scope,
      item.id,
      { kind: "route", routeId: route.tv_show! },
      { ...deps, remember: "host" },
    );
    // TV show has no target yet: an untyped record keeps the link.
    expect(done).toMatchObject({ status: "done", routeId: route.tv_show });
    const record = await getRecord(c.scope, done.recordId!);
    expect(record).toMatchObject({
      typeId: null,
      data: { url: "https://imdb.com/title/tt0903747", title: "Some Series (TV Series 2024– )" },
    });
    const row = await c.scope.findById(schema.records, record.id);
    expect(row!.source).toMatchObject({ kind: "inbox", inboxItemId: item.id });
    await expect(decideInboxItem(c.scope, item.id, { kind: "dismiss" }, deps)).rejects.toThrow(
      ConflictError,
    );

    // "Remember for this host" made a rule, so the next one is filed without the LLM.
    expect((await listRules(c.scope)).map((r) => r.name)).toContain("imdb.com → TV show");
    const next = await captureInboxItem(c.scope, { url: "https://imdb.com/title/tt7366338" }, deps);
    expect(next).toMatchObject({ status: "done", routeId: route.tv_show });
    expect(next.suggestion).toMatchObject({ decidedBy: "rule", confidence: 1 });
    expect(llm.requests).toHaveLength(1);
  });

  it("applies host rules without the LLM and maps typed records automatically", async () => {
    const item = await captureInboxItem(
      c.scope,
      { url: "https://www.goodreads.com/book/show/12345.A_Novel?from_search=true" },
      deps,
    );
    expect(item).toMatchObject({ status: "done", routeId: route.book });
    expect(llm.requests).toHaveLength(0);
    const record = await getRecord(c.scope, item.recordId!);
    expect(record.data).toEqual({
      title: "A Novel",
      link: "https://goodreads.com/book/show/12345.A_Novel",
      cover: "https://img.example/cover.jpg",
    });
  });

  it("sends ambiguous items straight to triage with AI off", async () => {
    await updateWorkspace(db, c.ownerId, c.ws.id, { settings: { aiEnabled: false } });
    try {
      const item = await captureInboxItem(
        c.scope,
        { url: "https://vm.tiktok.com/ZMabc123/" },
        deps,
      );
      expect(item).toMatchObject({ status: "triage", suggestion: null });
      expect(item.candidates).toHaveLength(5);
      // Same video as before: flagged as a duplicate.
      expect(item.duplicateOf).toMatchObject({ status: "done" });
      expect(llm.requests).toHaveLength(0);
    } finally {
      await updateWorkspace(db, c.ownerId, c.ws.id, { settings: { aiEnabled: true } });
    }
  });

  it("works with no LLM configured at all", async () => {
    const item = await captureInboxItem(
      c.scope,
      { url: "https://example.com/a" },
      {
        ...deps,
        llm: null,
      },
    );
    expect(item).toMatchObject({ status: "triage", suggestion: null });
    const saved = await decideInboxItem(c.scope, item.id, { kind: "save" }, deps);
    expect(saved).toMatchObject({ status: "done", routeId: null });
    expect((await getRecord(c.scope, saved.recordId!)).data).toMatchObject({
      url: "https://example.com/a",
    });
  });

  it("holds automatic picks for approval when the destination asks for it", async () => {
    await c.scope.update(schema.destinations, destinationId, { requireApproval: true });
    try {
      llm.answers.push({ route: "recipe", confidence: 0.99 });
      const item = await captureInboxItem(
        c.scope,
        { url: "https://www.tiktok.com/@cook/video/2" },
        deps,
      );
      expect(item).toMatchObject({
        status: "triage",
        suggestion: { routeId: route.recipe, needsApproval: true },
      });
      const approved = await decideInboxItem(
        c.scope,
        item.id,
        { kind: "route", routeId: route.recipe! },
        deps,
      );
      expect(approved.status).toBe("done");
      expect((await getRun(c.scope, approved.runId!)).status).toBe("succeeded");
    } finally {
      await c.scope.update(schema.destinations, destinationId, { requireApproval: false });
    }
  });

  it("flags the item when the destination rejects it", async () => {
    llm.answers.push({ route: "recipe", confidence: 0.8 });
    api.statuses.push(422);
    const item = await captureInboxItem(
      c.scope,
      { url: "https://www.tiktok.com/@cook/video/3" },
      deps,
    );
    expect(item.status).toBe("failed");
    expect(item.error).toContain('Sending to "Import into Recitree" failed');
    expect(item.runStatus).toBe("failed");
    // It can be decided again.
    const fixed = await decideInboxItem(c.scope, item.id, { kind: "save" }, deps);
    expect(fixed.status).toBe("done");
  });

  it("keeps items whose LLM call fails, with the error, in triage", async () => {
    const broken: InboxDeps = {
      ...deps,
      llm: {
        apiKey: "k",
        model: "test/model",
        fetch: async () => json({ error: { message: "rate limited" } }, 429),
      },
    };
    const item = await captureInboxItem(
      c.scope,
      { url: "https://www.tiktok.com/@x/video/9" },
      broken,
    );
    expect(item).toMatchObject({ status: "triage", suggestion: null });
    expect(item.error).toContain("429");
  });

  it("captures plain text and offers items that match another workspace", async () => {
    const note = await captureInboxItem(
      c.scope,
      { text: "call the plumber" },
      { ...deps, llm: null },
    );
    expect(note).toMatchObject({ status: "triage", url: null, text: "call the plumber" });

    const item = await captureInboxItem(
      c.scope,
      { url: "https://example.org/report" },
      {
        ...deps,
        llm: null,
      },
    );
    expect(item.otherWorkspace).toMatchObject({ id: other.ws.id, ruleName: "Work site" });
    const moved = await moveInboxItem(db, c.ownerId, c.scope, item.id, other.ws.id, deps);
    expect(moved.item).toMatchObject({ id: item.id, status: "done" });
    await expect(getInboxItem(c.scope, item.id)).rejects.toThrow();
    // Only the owner's workspaces are targets.
    const stranger = await newWorkspace("inbox_stranger");
    await expect(
      moveInboxItem(db, c.ownerId, other.scope, item.id, stranger.ws.id, deps),
    ).rejects.toThrow();
  });

  it("reprocesses, lists and counts", async () => {
    const item = await captureInboxItem(
      c.scope,
      { url: "https://example.com/later" },
      {
        ...deps,
        llm: null,
      },
    );
    await createRule(c.scope, {
      name: "Later pages",
      condition: `$contains(path, "/later")`,
      outcome: { kind: "route", routeId: route.book! },
    });
    const again = await reprocessInboxItem(c.scope, item.id, deps);
    expect(again).toMatchObject({ status: "done", routeId: route.book });

    const open = await listInbox(c.scope, { status: "open" });
    expect(open.items.every((i) => ["new", "triage", "failed"].includes(i.status))).toBe(true);
    expect(open.counts.done).toBeGreaterThan(3);
    const stats = await inboxStats(c.scope);
    expect(stats.decided.rule).toBeGreaterThanOrEqual(3);
    expect(stats.decided.llm).toBeGreaterThanOrEqual(1);
    expect(stats.decided.user).toBeGreaterThanOrEqual(2);
    const rules = await listRules(c.scope);
    expect(rules.find((r) => r.name === "Goodreads is books")!.hits).toBeGreaterThanOrEqual(1);

    const items = await c.scope.findMany(schema.inboxItems, {
      where: eq(schema.inboxItems.status, "done"),
    });
    expect(items.length).toBe(open.counts.done);
  });
});
