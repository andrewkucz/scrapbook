/**
 * The type library: every template copies cleanly with working views, and its fields fit the
 * keys that the enricher presets and export templates assume.
 */
import { schema } from "@scrapbook/db";
import { createTestDb } from "@scrapbook/db/testing";
import { evaluateMapping } from "@scrapbook/connectors";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { ENRICHER_PRESETS } from "./enrichers";
import { EXPORT_TEMPLATES } from "./exporters";
import olSearch from "./fixtures/openlibrary-search.json" with { type: "json" };
import tmdbDetail from "./fixtures/tmdb-detail.json" with { type: "json" };
import { coerceImported } from "./importers";
import { createRecord } from "./records";
import { WorkspaceScope } from "./scope";
import { createTestUser } from "./test-helpers";
import { TYPE_TEMPLATES, addTypeFromTemplate } from "./type-templates";
import { deleteType, listTypes, updateType } from "./types";
import { listViews } from "./views";
import { createWorkspace } from "./workspaces";

const db = createTestDb();
afterAll(() => db.$client.end());

describe("type library", () => {
  let workspace: Awaited<ReturnType<typeof createWorkspace>>;
  let scope: WorkspaceScope;

  beforeAll(async () => {
    const user = await createTestUser(db);
    workspace = await createWorkspace(db, user.id, { key: "library_main", name: "Library" });
    scope = new WorkspaceScope(db, workspace.id);
  });

  it.each(TYPE_TEMPLATES.map((t) => [t.key, t] as const))(
    "copies %s with its fields and views",
    async (_key, template) => {
      const type = await addTypeFromTemplate(scope, workspace, template.key);
      expect(type).toMatchObject({ key: template.key, name: template.name, icon: template.icon });
      expect(type.fields.map((f) => f.key)).toEqual(template.fields.map((f) => f.key));

      const views = await listViews(scope, type.id);
      expect(views.map((v) => v.name)).toEqual(template.views.map((v) => v.name));
      expect(views.flatMap((v) => v.issues)).toEqual([]);

      const record = await createRecord(scope, {
        typeId: type.id,
        data: { [template.titleField]: "Example" },
      });
      expect(record).toMatchObject({ title: "Example", valid: true });
    },
  );

  it("makes a separate second copy, and edits never reach the library", async () => {
    const before = structuredClone(TYPE_TEMPLATES[0]!);
    const second = await addTypeFromTemplate(scope, workspace, before.key);
    expect(second).toMatchObject({ key: `${before.key}_2`, name: `${before.name} 2` });

    await updateType(scope, workspace, {
      id: second.id,
      name: "Mine",
      fields: second.fields.slice(0, 1),
    });
    expect(TYPE_TEMPLATES[0]).toEqual(before);
    const first = (await listTypes(scope, workspace)).find((t) => t.key === before.key);
    expect(first?.fields).toHaveLength(before.fields.length);
  });

  it("deletes a copy together with its views", async () => {
    const copy = await addTypeFromTemplate(scope, workspace, "book");
    await deleteType(scope, workspace, copy.id);
    const left = await scope.findMany(schema.views, { where: eq(schema.views.typeId, copy.id) });
    expect(left).toEqual([]);
  });

  it("rejects an unknown template", async () => {
    await expect(addTypeFromTemplate(scope, workspace, "nope")).rejects.toThrow(
      "Template not found",
    );
  });

  it.each([
    ["book", "openlibrary", olSearch.docs[0]],
    ["movie_or_show", "tmdb", tmdbDetail],
    [
      "restaurant",
      "google_places",
      {
        displayName: { text: "Example Place" },
        formattedAddress: "1 Example St",
        location: { latitude: 40.7, longitude: -74 },
        websiteUri: "https://place.example",
        primaryTypeDisplayName: { text: "Ramen restaurant" },
      },
    ],
    [
      "bookmark",
      "page_metadata",
      { title: "A page", description: "About", image: "https://x.example/i.png" },
    ],
  ])("%s takes what the %s preset fills in", async (key, presetKey, payload) => {
    const template = TYPE_TEMPLATES.find((t) => t.key === key)!;
    const preset = ENRICHER_PRESETS.find((p) => p.key === presetKey)!;
    const mapped = (await evaluateMapping(preset.mapping, { payload })) as Record<string, unknown>;
    const keys = template.fields.map((f) => f.key);
    expect(Object.keys(mapped).filter((k) => !keys.includes(k))).toEqual([]);

    const type = (await listTypes(scope, workspace)).find((t) => t.key === key)!;
    const record = await createRecord(scope, {
      typeId: type.id,
      data: coerceImported(type.fields, mapped),
    });
    expect(record.issues).toEqual([]);
  });

  it.each([
    ["movie/123", "123"],
    ["123", "123"],
    ["tv/123", null],
    [undefined, undefined],
  ])("exports TMDB id %s to Letterboxd as %s", async (id, expected) => {
    const { mapping } = EXPORT_TEMPLATES.find((t) => t.key === "letterboxd_import_csv")!;
    const data = { title: "Example", ...(id ? { tmdb: { provider: "tmdb", id } } : {}) };
    const row = (await evaluateMapping(mapping, { record: { data } })) as { tmdbID?: unknown };
    expect(row.tmdbID).toBe(expected);
  });
});
