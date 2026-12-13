import { readFileSync } from "node:fs";

import { createTestDb } from "@scrapbook/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { type InboxDeps, captureInboxItem, decideInboxItem } from "./inbox";
import { dismissRuleSuggestion, getEval, ruleSuggestions, sightings, startEval } from "./learning";
import { createRecord } from "./records";
import { addStarterRoutes, listRoutes } from "./routes";
import { createRule } from "./rules";
import { WorkspaceScope } from "./scope";
import { SecretBox } from "./secrets";
import { createTestUser } from "./test-helpers";
import { type Workspace, createWorkspace } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

const llmFixture = JSON.parse(
  readFileSync(new URL("./fixtures/openrouter-classify.json", import.meta.url), "utf8"),
) as { choices: { message: { content: string } }[] };

/** Every page is a bare HTML page with a title; nothing leaves the process. */
const webFetch = async (input: string) =>
  new Response(`<html><head><title>Page ${input}</title></head></html>`, {
    headers: { "content-type": "text/html" },
  });

type Ctx = { ws: Workspace; scope: WorkspaceScope };

describe("the learning loop", () => {
  let owner: string;
  let c: Ctx;
  let hidden: Ctx;
  let visible: Ctx;
  let route: Record<string, string>;
  const deps: InboxDeps = {
    box: new SecretBox(Buffer.alloc(32, 5).toString("base64")),
    webFetch,
    llm: null,
  };

  beforeAll(async () => {
    owner = (await createTestUser(db)).id;
    const make = async (key: string, settings = {}) => {
      const ws = await createWorkspace(db, owner, { key, name: key, settings });
      return { ws, scope: new WorkspaceScope(db, ws.id) };
    };
    c = await make("learn_main");
    visible = await make("learn_visible");
    hidden = await make("learn_hidden", { hiddenFromSearch: true });
    await addStarterRoutes(c.scope);
    route = Object.fromEntries((await listRoutes(c.scope)).map((r) => [r.key, r.id]));
  });

  const fileByHand = async (url: string, routeKey: string) => {
    const item = await captureInboxItem(c.scope, { url }, deps);
    return decideInboxItem(c.scope, item.id, { kind: "route", routeId: route[routeKey]! }, deps);
  };

  it("suggests a host rule once a host keeps going to one route", async () => {
    await fileByHand("https://videos.example/a", "recipe");
    await fileByHand("https://videos.example/b", "recipe");
    expect(await ruleSuggestions(c.scope)).toEqual([]);
    await fileByHand("https://videos.example/c", "recipe");
    // Mixed hosts don't qualify (2 of 3 = 67% < 80%).
    await fileByHand("https://mixed.example/a", "book");
    await fileByHand("https://mixed.example/b", "book");
    await fileByHand("https://mixed.example/c", "movie");

    const [s, ...rest] = await ruleSuggestions(c.scope);
    expect(rest).toEqual([]);
    expect(s).toMatchObject({
      host: "videos.example",
      routeId: route.recipe,
      routePath: ["Recipe"],
      count: 3,
      total: 3,
      rule: {
        condition: 'host = "videos.example"',
        outcome: { kind: "route", routeId: route.recipe },
      },
    });

    // Dismissed suggestions stay gone; so do hosts a rule now decides.
    await dismissRuleSuggestion(c.scope, s!.key);
    expect(await ruleSuggestions(c.scope)).toEqual([]);
    await fileByHand("https://shop.example/1", "restaurant");
    await fileByHand("https://shop.example/2", "restaurant");
    await fileByHand("https://shop.example/3", "restaurant");
    expect((await ruleSuggestions(c.scope)).map((x) => x.host)).toEqual(["shop.example"]);
    await createRule(c.scope, {
      name: "Shop",
      condition: `host = "shop.example"`,
      outcome: { kind: "route", routeId: route.restaurant! },
    });
    expect(await ruleSuggestions(c.scope)).toEqual([]);
  });

  it("finds where a URL was seen before, skipping hidden workspaces", async () => {
    const url = "https://seen.example/page";
    const first = await captureInboxItem(c.scope, { url }, deps);
    await createRecord(visible.scope, { typeId: null, data: { url, title: "Saved elsewhere" } });
    await createRecord(hidden.scope, { typeId: null, data: { url, title: "Private" } });
    await captureInboxItem(hidden.scope, { url }, deps);
    const second = await captureInboxItem(c.scope, { url: `${url}?utm_source=x` }, deps);

    const found = await sightings(c.scope, second.id);
    expect(found.map((f) => [f.kind, f.workspaceName, f.title])).toEqual(
      expect.arrayContaining([
        ["inbox", "learn_main", "Page https://seen.example/page"],
        ["record", "learn_visible", "Saved elsewhere"],
      ]),
    );
    expect(found).toHaveLength(2);
    expect(found.find((f) => f.kind === "inbox")!.id).toBe(first.id);
  });

  it("replays hand-made decisions against a model", async () => {
    await expect(startEval(c.scope, {}, {})).rejects.toThrow(/OPENROUTER_API_KEY/);

    const requests: { model: string; messages: { content: string }[] }[] = [];
    // A model that always says "recipe" with high confidence.
    const fetch = async (_url: string, init?: RequestInit) => {
      requests.push(JSON.parse(init?.body as string));
      const body = structuredClone(llmFixture);
      body.choices[0]!.message.content = JSON.stringify({
        route: "recipe",
        confidence: 0.9,
        reason: "Always.",
      });
      return new Response(JSON.stringify(body), {
        headers: { "content-type": "application/json" },
      });
    };
    const ev = await startEval(
      c.scope,
      { model: "test/other-model", limit: 100 },
      { llm: { apiKey: "k", model: "test/default", fetch } },
    );
    // Every hand-made decision so far had all 5 leaves as candidates.
    expect(ev.status).toBe("done");
    expect(ev.total).toBe(ev.done);
    expect(ev.total).toBe(9);
    expect(requests.every((r) => r.model === "test/other-model")).toBe(true);
    // Only the 3 recipe decisions were right; all were confident.
    expect(ev.correct).toBe(3);
    expect(ev.confident).toBe(ev.total);
    expect(ev.confidentCorrect).toBe(3);
    expect(ev.perRoute.find((p) => p.routeId === route.recipe)).toMatchObject({
      path: ["Recipe"],
      total: 3,
      correct: 3,
    });
    // A replay never shows the model its own answer.
    const replayed = ev.cases.find((x) => x.url === "https://videos.example/c")!;
    const prompt = requests[ev.cases.indexOf(replayed)]!.messages[1]!.content;
    expect(prompt).not.toContain("videos.example/c →");
    expect((await getEval(c.scope, ev.id)).cases).toHaveLength(ev.total);
  });
});
