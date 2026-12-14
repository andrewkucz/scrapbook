/**
 * Phase 9: enrichers as data. Open Library (no key) and TMDB (bearer token) presets against
 * fixtures, a ScrapeLoom page read, and the preview → apply → refresh flow. No live calls.
 */
import { createTestDb } from "@scrapbook/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { createAccount } from "./accounts";
import { autoEnrichRecord, queueAutoEnrich } from "./auto-enrich";
import {
  ENRICHER_PRESETS,
  applyEnrichment,
  createEnricher,
  previewEnrichment,
  updateEnricher,
  refreshEnrichment,
  searchEnrichment,
} from "./enrichers";
import olSearch from "./fixtures/openlibrary-search.json" with { type: "json" };
import tmdbDetail from "./fixtures/tmdb-detail.json" with { type: "json" };
import tmdbSearch from "./fixtures/tmdb-search.json" with { type: "json" };
import { createRecord, getRecord } from "./records";
import { WorkspaceScope } from "./scope";
import { SecretBox } from "./secrets";
import { createTestUser } from "./test-helpers";
import { createType } from "./types";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

const box = new SecretBox(Buffer.alloc(32, 5).toString("base64"));

type Call = { url: string; method: string; headers: Headers; body: string | null };

/** Values: a JSON body, an HTML string, or a handler. */
function fakeFetch(routes: Record<string, unknown>) {
  const calls: Call[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const call = {
      url: String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: (init?.body as string | null) ?? null,
    };
    calls.push(call);
    const match = Object.keys(routes).find((prefix) => call.url.startsWith(prefix));
    if (!match) return new Response("not found", { status: 404 });
    const r = routes[match];
    if (typeof r === "function") return (r as (c: Call) => Response)(call);
    return new Response(typeof r === "string" ? r : JSON.stringify(r), {
      status: 200,
      headers: { "content-type": typeof r === "string" ? "text/html" : "application/json" },
    });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

const preset = (key: string) => ENRICHER_PRESETS.find((p) => p.key === key)!;

describe("enrichers", () => {
  let scope: WorkspaceScope;
  let readsType: string;
  let watchType: string;

  beforeAll(async () => {
    const user = await createTestUser(db);
    const ws = await createWorkspace(db, user.id, { key: "enrich_main", name: "Enrich" });
    scope = new WorkspaceScope(db, ws.id);
    readsType = (
      await createType(scope, ws, {
        name: "Reads",
        fields: [
          { key: "title", name: "Title", kind: "text", options: {} },
          { key: "author", name: "Author", kind: "text", options: {} },
          { key: "year", name: "Year", kind: "number", options: { integer: true } },
          { key: "pages", name: "Pages", kind: "number", options: {} },
          { key: "cover", name: "Cover", kind: "image", options: {} },
          {
            key: "ol",
            name: "Open Library",
            kind: "externalRef",
            options: { provider: "openlibrary" },
          },
          { key: "link", name: "Link", kind: "url", options: {} },
          { key: "description", name: "Description", kind: "longText", options: {} },
        ],
      })
    ).id;
    watchType = (
      await createType(scope, ws, {
        name: "Watch",
        fields: [
          { key: "title", name: "Title", kind: "text", options: {} },
          { key: "year", name: "Year", kind: "number", options: {} },
          { key: "overview", name: "Overview", kind: "longText", options: {} },
          {
            key: "genres",
            name: "Genres",
            kind: "multiSelect",
            options: {
              choices: [
                { key: "drama", label: "Drama" },
                { key: "mystery", label: "Mystery" },
              ],
            },
          },
          { key: "tmdb", name: "TMDB", kind: "externalRef", options: { provider: "tmdb" } },
        ],
      })
    ).id;
  });

  it("searches, previews and fills only empty fields, then stores the ref", async () => {
    const p = preset("openlibrary");
    const enricher = await createEnricher(scope, {
      name: p.name,
      provider: p.provider,
      kind: p.kind,
      config: p.config,
      typeId: readsType,
      refField: "ol",
      query: p.query,
      mapping: p.mapping,
    });
    const record = await createRecord(scope, {
      typeId: readsType,
      data: { title: "Example Work", year: 2001 },
    });
    const { fetch, calls } = fakeFetch({ "https://openlibrary.org/search.json": olSearch });

    const found = await searchEnrichment(
      scope,
      { id: enricher.id, recordId: record.id },
      { box, fetch },
    );
    expect(calls[0]?.url).toContain("q=Example%20Work");
    expect(found.candidates.map((c) => c.id)).toEqual(["/works/OL100W", "/works/OL200W"]);
    expect(found.candidates[0]).toMatchObject({
      title: "The Example Work",
      subtitle: "Ada Example, Bo Sample · 1999",
      image: "https://covers.openlibrary.org/b/id/12345-M.jpg",
    });

    const preview = await previewEnrichment(
      scope,
      { id: enricher.id, recordId: record.id, candidate: found.candidates[0]! },
      { box, fetch },
    );
    const byField = Object.fromEntries(preview.changes.map((c) => [c.field, c]));
    expect(byField.title).toMatchObject({ to: "The Example Work", apply: false });
    expect(byField.year).toMatchObject({ from: 2001, to: 1999, apply: false });
    expect(byField.author).toMatchObject({ from: null, to: "Ada Example, Bo Sample", apply: true });
    expect(byField.ol).toMatchObject({
      to: {
        provider: "openlibrary",
        id: "/works/OL100W",
        url: "https://openlibrary.org/works/OL100W",
      },
      apply: true,
    });
    // `isbn` isn't a field of this type, so it's ignored.
    expect(byField.isbn).toBeUndefined();

    const applied = await applyEnrichment(
      scope,
      { id: enricher.id, recordId: record.id, candidate: found.candidates[0]! },
      { box, fetch },
    );
    expect(applied.changed.toSorted()).toEqual(["author", "cover", "ol", "pages"]);
    const after = await getRecord(scope, record.id);
    expect(after.data).toMatchObject({ title: "Example Work", year: 2001, pages: 320 });
    expect(after.externalRefs).toContainEqual(
      expect.objectContaining({ provider: "openlibrary", externalId: "/works/OL100W" }),
    );

    // Choosing fields explicitly overrides the "only empty" default.
    const chosen = await applyEnrichment(
      scope,
      { id: enricher.id, recordId: record.id, candidate: found.candidates[0]!, fields: ["year"] },
      { box, fetch },
    );
    expect(chosen.changed).toEqual(["year"]);
    expect((await getRecord(scope, record.id)).data.year).toBe(1999);

    // No lookup step: refresh asks for a new search.
    await expect(
      refreshEnrichment(scope, { id: enricher.id, recordId: record.id }, { box, fetch }),
    ).rejects.toThrow(/no lookup/);
  });

  it("uses the account's bearer token, filters results and looks the pick up", async () => {
    const p = preset("tmdb");
    const account = await createAccount(scope, box, {
      provider: "tmdb",
      label: "Token",
      credential: { type: "bearer", token: "tmdb-fixture-token" },
    });
    await expect(
      createEnricher(scope, {
        name: "x",
        provider: "other",
        kind: "http",
        config: p.config,
        typeId: watchType,
        mapping: p.mapping,
        accountId: account.id,
      }),
    ).rejects.toThrow(/is for tmdb/);
    const enricher = await createEnricher(scope, {
      name: p.name,
      provider: p.provider,
      kind: p.kind,
      config: p.config,
      typeId: watchType,
      refField: "tmdb",
      query: p.query,
      mapping: p.mapping.replace('"genres": payload.genres.name', '"genres": payload.genres.name'),
      accountId: account.id,
    });
    const record = await createRecord(scope, { typeId: watchType, data: { title: "Example" } });
    const { fetch, calls } = fakeFetch({
      "https://api.themoviedb.org/3/search/multi": tmdbSearch,
      "https://api.themoviedb.org/3/movie/42": tmdbDetail,
    });
    const found = await searchEnrichment(
      scope,
      { id: enricher.id, recordId: record.id },
      { box, fetch },
    );
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer tmdb-fixture-token");
    expect(found.candidates.map((c) => [c.id, c.subtitle])).toEqual([
      ["movie/42", "Film · 2001"],
      ["tv/99", "TV · 2015"],
    ]);

    const applied = await applyEnrichment(
      scope,
      { id: enricher.id, recordId: record.id, candidate: found.candidates[0]! },
      { box, fetch },
    );
    expect(calls[1]?.url).toBe("https://api.themoviedb.org/3/movie/42");
    expect(applied.after.data).toMatchObject({
      title: "Example",
      year: 2001,
      overview: "A fixture used in tests.",
      genres: ["drama", "mystery"],
      tmdb: { provider: "tmdb", id: "movie/42", url: "https://www.themoviedb.org/movie/42" },
    });

    // Refresh looks the stored id up again, without a search.
    const refreshed = await refreshEnrichment(
      scope,
      { id: enricher.id, recordId: record.id },
      { box, fetch },
    );
    expect(refreshed.changed).toEqual([]);
    expect(calls.at(-1)?.url).toBe("https://api.themoviedb.org/3/movie/42");

    const failing = fakeFetch({
      "https://api.themoviedb.org": () => new Response("nope", { status: 401 }),
    });
    await expect(
      searchEnrichment(
        scope,
        { id: enricher.id, recordId: record.id },
        { box, fetch: failing.fetch },
      ),
    ).rejects.toThrow(/answered 401/);
  });

  it("reads the record's URL with a ScrapeLoom definition", async () => {
    const p = preset("page_metadata");
    const enricher = await createEnricher(scope, {
      name: p.name,
      provider: p.provider,
      kind: p.kind,
      config: p.config,
      typeId: readsType,
      mapping: p.mapping.replace('"image"', '"cover"'),
    });
    const html = `<!doctype html><html><head><title>Fixture page</title>
      <meta property="og:title" content="Fixture Title">
      <meta property="og:description" content="Fixture description.">
      <meta property="og:image" content="https://example.com/cover.jpg"></head><body></body></html>`;
    const { fetch } = fakeFetch({ "https://example.com/page": html });
    const record = await createRecord(scope, {
      typeId: readsType,
      data: { title: "Page", link: "https://example.com/page" },
    });
    const found = await searchEnrichment(
      scope,
      { id: enricher.id, recordId: record.id },
      { box, fetch },
    );
    expect(found.candidates).toHaveLength(1);
    expect(found.candidates[0]?.title).toBe("Fixture Title");
    const applied = await applyEnrichment(
      scope,
      { id: enricher.id, recordId: record.id, candidate: found.candidates[0]! },
      { box, fetch },
    );
    expect(applied.after.data).toMatchObject({
      title: "Page",
      description: "Fixture description.",
      cover: "https://example.com/cover.jpg",
    });

    const noUrl = await createRecord(scope, { typeId: readsType, data: { title: "No link" } });
    await expect(
      searchEnrichment(scope, { id: enricher.id, recordId: noUrl.id }, { box, fetch }),
    ).rejects.toThrow(/no URL/);
  });

  it("enriches on capture: single needs one match, first takes the top one", async () => {
    const p = preset("openlibrary");
    const config = {
      name: p.name,
      provider: p.provider,
      kind: p.kind,
      config: p.config,
      typeId: readsType,
      refField: "ol",
      query: p.query,
      mapping: p.mapping,
    };
    const sent: unknown[] = [];
    const jobs = { send: async (_name: string, data: unknown) => (sent.push(data), "job-1") };
    const record = await createRecord(scope, { typeId: readsType, data: { title: "Example" } });
    // Only types with an auto enricher get a job.
    expect(await queueAutoEnrich(scope, jobs as never, record)).toBeNull();

    const enricher = await createEnricher(scope, { ...config, name: "Auto", auto: "single" });
    expect(enricher.auto).toBe("single");
    expect(await queueAutoEnrich(scope, jobs as never, record)).toBe("job-1");
    expect(sent).toEqual([{ workspaceId: scope.workspaceId, recordId: record.id }]);

    const { fetch } = fakeFetch({ "https://openlibrary.org/search.json": olSearch });
    const skipped = await autoEnrichRecord(scope, record.id, { box, fetch });
    expect(skipped).toMatchObject([{ status: "skipped", reason: "2 possible matches" }]);
    expect((await getRecord(scope, record.id)).data.author).toBeUndefined();

    await updateEnricher(scope, enricher.id, { ...config, name: "Auto", auto: "first" });
    const applied = await autoEnrichRecord(scope, record.id, { box, fetch });
    expect(applied).toMatchObject([{ status: "applied", enricherId: enricher.id }]);
    const after = await getRecord(scope, record.id);
    // Empty fields filled; the captured title kept.
    expect(after.data).toMatchObject({ title: "Example", author: "Ada Example, Bo Sample" });

    // A failing source is noted, never thrown.
    const failing = fakeFetch({});
    const other = await createRecord(scope, { typeId: readsType, data: { title: "Nope" } });
    const failed = await autoEnrichRecord(scope, other.id, { box, fetch: failing.fetch });
    expect(failed[0]).toMatchObject({ status: "failed" });
    expect((await getRecord(scope, other.id)).enrichment).toMatchObject([{ status: "failed" }]);
    await updateEnricher(scope, enricher.id, { ...config, name: "Auto", auto: "off" });
  });
});
