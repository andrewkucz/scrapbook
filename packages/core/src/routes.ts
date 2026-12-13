/**
 * Routes (ADR 0010): the classifier's label set, a small tree. Groups hold children; items
 * always end on a leaf. A route's target says what applying it does: create a record of a
 * type, call a destination, both, or (with neither) save an untyped record.
 */
import { MappingError, compileMapping } from "@scrapbook/connectors";
import type { Route } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import { type FieldDef, type TypeSettings, titleFieldOf, toKey } from "@scrapbook/fields";
import { asc, inArray } from "drizzle-orm";

import { ConflictError, NotFoundError, ValidationError } from "./errors";
import type { WorkspaceScope } from "./scope";
import starter from "./seeds/starter-routes.json" with { type: "json" };

export type RouteRow = typeof schema.routes.$inferSelect;

/** Routes with their tree position worked out. */
export type RouteTree = {
  rows: RouteRow[];
  byId: Map<string, RouteRow>;
  children: Map<string | null, RouteRow[]>;
  leaves: RouteRow[];
  /** Labels from the root. */
  path(id: string): string[];
  /** A leaf stays itself; a group becomes every leaf under it. */
  expand(ids: string[]): string[];
};

export function routeTree(rows: RouteRow[]): RouteTree {
  const sorted = [...rows].sort(
    (a, b) => a.position - b.position || a.createdAt.getTime() - b.createdAt.getTime(),
  );
  const byId = new Map(sorted.map((r) => [r.id, r]));
  const children = new Map<string | null, RouteRow[]>();
  for (const r of sorted) {
    const parent = r.parentId && byId.has(r.parentId) ? r.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), r]);
  }
  const isLeaf = (id: string) => !children.get(id)?.length;
  const leavesUnder = (id: string): string[] =>
    isLeaf(id) ? [id] : (children.get(id) ?? []).flatMap((c) => leavesUnder(c.id));
  const leaves: RouteRow[] = [];
  const walk = (parent: string | null) => {
    for (const r of children.get(parent) ?? []) {
      if (isLeaf(r.id)) leaves.push(r);
      else walk(r.id);
    }
  };
  walk(null);
  return {
    rows: sorted,
    byId,
    children,
    leaves,
    path(id) {
      const out: string[] = [];
      const seen = new Set<string>();
      for (
        let r = byId.get(id);
        r && !seen.has(r.id);
        r = r.parentId ? byId.get(r.parentId) : undefined
      ) {
        seen.add(r.id);
        out.unshift(r.label);
      }
      return out;
    },
    expand(ids) {
      const out = new Set<string>();
      for (const id of ids) if (byId.has(id)) for (const leaf of leavesUnder(id)) out.add(leaf);
      // Keep tree order.
      return leaves.filter((l) => out.has(l.id)).map((l) => l.id);
    },
  };
}

export async function loadRouteTree(scope: WorkspaceScope): Promise<RouteTree> {
  return routeTree(await scope.findMany(schema.routes, { orderBy: asc(schema.routes.position) }));
}

async function toRoutes(
  scope: WorkspaceScope,
  tree: RouteTree,
  rows = tree.rows,
): Promise<Route[]> {
  const typeIds = [...new Set(rows.flatMap((r) => (r.typeId ? [r.typeId] : [])))];
  const destIds = [...new Set(rows.flatMap((r) => (r.destinationId ? [r.destinationId] : [])))];
  const [types, dests] = await Promise.all([
    typeIds.length
      ? scope.findMany(schema.typeDefs, { where: inArray(schema.typeDefs.id, typeIds) })
      : [],
    destIds.length
      ? scope.findMany(schema.destinations, { where: inArray(schema.destinations.id, destIds) })
      : [],
  ]);
  return rows.map((r) => ({
    id: r.id,
    key: r.key,
    label: r.label,
    description: r.description,
    examples: r.examples,
    parentId: r.parentId,
    path: tree.path(r.id),
    isGroup: !!tree.children.get(r.id)?.length,
    typeId: r.typeId,
    typeName: types.find((t) => t.id === r.typeId)?.name ?? null,
    destinationId: r.destinationId,
    destinationName: dests.find((d) => d.id === r.destinationId)?.name ?? null,
    recordMap: r.recordMap,
    autoApplyThreshold: r.autoApplyThreshold,
    position: r.position,
    updatedAt: r.updatedAt.toISOString(),
  }));
}

/** Depth-first tree order: each group followed by its children. */
export async function listRoutes(scope: WorkspaceScope): Promise<Route[]> {
  const tree = await loadRouteTree(scope);
  const ordered: RouteRow[] = [];
  const walk = (parent: string | null) => {
    for (const r of tree.children.get(parent) ?? []) {
      ordered.push(r);
      walk(r.id);
    }
  };
  walk(null);
  return toRoutes(scope, tree, ordered);
}

async function getRoute(scope: WorkspaceScope, id: string): Promise<Route> {
  const tree = await loadRouteTree(scope);
  const row = tree.byId.get(id);
  if (!row) throw new NotFoundError("Route not found");
  const [route] = await toRoutes(scope, tree, [row]);
  return route!;
}

type RouteInput = {
  key?: string;
  label: string;
  description?: string | null;
  examples?: string[];
  parentId?: string | null;
  typeId?: string | null;
  destinationId?: string | null;
  recordMap?: string | null;
  autoApplyThreshold?: number | null;
  position?: number;
};

async function checkRoute(scope: WorkspaceScope, input: RouteInput, id: string | null) {
  if (input.parentId) {
    const tree = await loadRouteTree(scope);
    if (!tree.byId.has(input.parentId)) {
      throw new ValidationError("Parent route not found", [
        { field: "parentId", message: "Not found" },
      ]);
    }
    // A route can't move under itself or its own descendants.
    for (let p: string | null = input.parentId; p; p = tree.byId.get(p)?.parentId ?? null) {
      if (p === id) {
        throw new ValidationError("A route can't be inside itself", [
          { field: "parentId", message: "Would make a loop" },
        ]);
      }
    }
  }
  if (input.typeId && !(await scope.findById(schema.typeDefs, input.typeId))) {
    throw new ValidationError("Type not found", [{ field: "typeId", message: "Not found" }]);
  }
  if (input.destinationId && !(await scope.findById(schema.destinations, input.destinationId))) {
    throw new ValidationError("Destination not found", [
      { field: "destinationId", message: "Not found" },
    ]);
  }
  if (input.recordMap) {
    try {
      compileMapping(input.recordMap);
    } catch (e) {
      const err = e as MappingError;
      throw new ValidationError(`The record mapping isn't valid JSONata: ${err.message}`, [
        { field: "recordMap", message: err.message },
      ]);
    }
  }
}

function routeValues(input: RouteInput) {
  return {
    label: input.label.trim(),
    description: input.description?.trim() || null,
    examples: (input.examples ?? []).map((e) => e.trim()).filter(Boolean),
    parentId: input.parentId ?? null,
    typeId: input.typeId ?? null,
    destinationId: input.destinationId ?? null,
    recordMap: input.recordMap?.trim() || null,
    autoApplyThreshold: input.autoApplyThreshold ?? null,
  };
}

async function freeRouteKey(scope: WorkspaceScope, base: string): Promise<string> {
  const taken = new Set((await scope.findMany(schema.routes)).map((r) => r.key));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}_${n}`)) return `${base}_${n}`;
}

export async function createRoute(scope: WorkspaceScope, input: RouteInput): Promise<Route> {
  await checkRoute(scope, input, null);
  let key: string;
  if (input.key) {
    key = input.key;
    const clash = await scope.findMany(schema.routes);
    if (clash.some((r) => r.key === key)) {
      throw new ConflictError(`A route with key "${key}" already exists`);
    }
  } else {
    key = await freeRouteKey(scope, toKey(input.label, "route"));
  }
  const siblings = (await scope.findMany(schema.routes)).filter(
    (r) => r.parentId === (input.parentId ?? null),
  );
  const row = await scope.insert(schema.routes, {
    key,
    ...routeValues(input),
    position: input.position ?? siblings.length,
  });
  return getRoute(scope, row.id);
}

export async function updateRoute(
  scope: WorkspaceScope,
  id: string,
  input: RouteInput,
): Promise<Route> {
  if (!(await scope.findById(schema.routes, id))) throw new NotFoundError("Route not found");
  await checkRoute(scope, input, id);
  await scope.update(schema.routes, id, {
    ...routeValues(input),
    ...(input.position !== undefined ? { position: input.position } : {}),
  });
  return getRoute(scope, id);
}

/** Route ids a rule outcome points at. */
export function outcomeRouteIds(outcome: schema.RuleOutcome): string[] {
  return outcome.kind === "route" ? [outcome.routeId] : outcome.routeIds;
}

/** Fails while rules point at the route or any route under it. Children go with it. */
export async function deleteRoute(scope: WorkspaceScope, id: string): Promise<boolean> {
  const tree = await loadRouteTree(scope);
  if (!tree.byId.has(id)) throw new NotFoundError("Route not found");
  const doomed = new Set<string>();
  const collect = (rid: string) => {
    doomed.add(rid);
    for (const c of tree.children.get(rid) ?? []) collect(c.id);
  };
  collect(id);
  const rules = await scope.findMany(schema.rules);
  const using = rules.filter((r) => outcomeRouteIds(r.outcome).some((x) => doomed.has(x)));
  if (using.length) {
    const names = using.map((r) => `"${r.name}"`).join(", ");
    throw new ConflictError(
      `Rules point at this route or a route under it: ${names}. Change or delete them first.`,
    );
  }
  await scope.delete(schema.routes, id);
  return true;
}

// ---------- Record mapping ----------

/** What a route's record mapping sees. */
export type RecordMapContext = {
  url: string | null;
  signals: Record<string, unknown>;
  item: { id: string; url: string | null; text: string | null; source: Record<string, unknown> };
};

const jsonString = (s: string) => JSON.stringify(s);

/**
 * The automatic record mapping for a type: the title field gets the page title, the first
 * URL field the URL, the first image field the preview image, and a long text field named
 * like a description gets the description. Returned as editable JSONata.
 */
export function automaticRecordMap(fields: FieldDef[], settings: TypeSettings): string {
  const title = titleFieldOf(fields, settings);
  const lines: string[] = [];
  const used = new Set<string>();
  const add = (field: FieldDef | undefined, expr: string) => {
    if (!field || used.has(field.key)) return;
    used.add(field.key);
    lines.push(`  ${jsonString(field.key)}: ${expr}`);
  };
  const url = fields.find((f) => f.kind === "url");
  if (title && title.kind !== "url") {
    add(title, "signals.title ? signals.title : (item.text ? $substring(item.text, 0, 200) : url)");
  }
  add(url, "url");
  add(
    fields.find((f) => f.kind === "image"),
    "signals.image",
  );
  add(
    fields.find((f) => f.kind === "longText" && /desc|summary|note|caption/i.test(f.key)),
    "signals.caption ? signals.caption : signals.description",
  );
  return lines.length ? `{\n${lines.join(",\n")}\n}` : "{}";
}

export async function suggestRecordMap(scope: WorkspaceScope, typeId: string): Promise<string> {
  const type = await scope.findById(schema.typeDefs, typeId);
  if (!type) throw new NotFoundError("Type not found");
  return automaticRecordMap(type.fields as FieldDef[], type.settings as TypeSettings);
}

// ---------- Starter seed ----------

type StarterSeed = {
  routes: {
    key: string;
    parent?: string;
    label: string;
    description?: string;
    examples?: string[];
  }[];
  rules: {
    name: string;
    priority: number;
    condition: string;
    outcome: { kind: "route"; route: string } | { kind: "narrow"; routes: string[] };
  }[];
};

/**
 * Adds the starter routes and their rules. Routes whose key exists are reused, so running it
 * twice adds nothing; a rule is skipped when one with the same name exists.
 */
export async function addStarterRoutes(
  scope: WorkspaceScope,
): Promise<{ routes: number; rules: number }> {
  const seed = starter as StarterSeed;
  return scope.transaction(async (tx) => {
    const existing = await tx.findMany(schema.routes);
    const ids = new Map(existing.map((r) => [r.key, r.id]));
    let addedRoutes = 0;
    // Positions count per parent, after any existing siblings.
    const nextPosition = new Map<string | null, number>();
    for (const r of existing) {
      nextPosition.set(r.parentId, Math.max(nextPosition.get(r.parentId) ?? 0, r.position + 1));
    }
    for (const r of seed.routes) {
      if (ids.has(r.key)) continue;
      const parentId = r.parent ? (ids.get(r.parent) ?? null) : null;
      const position = nextPosition.get(parentId) ?? 0;
      nextPosition.set(parentId, position + 1);
      const row = await tx.insert(schema.routes, {
        key: r.key,
        label: r.label,
        description: r.description ?? null,
        examples: r.examples ?? [],
        parentId,
        position,
      });
      ids.set(r.key, row.id);
      addedRoutes++;
    }
    const names = new Set((await tx.findMany(schema.rules)).map((r) => r.name));
    let addedRules = 0;
    for (const rule of seed.rules) {
      if (names.has(rule.name)) continue;
      const outcome: schema.RuleOutcome =
        rule.outcome.kind === "route"
          ? { kind: "route", routeId: ids.get(rule.outcome.route)! }
          : { kind: "narrow", routeIds: rule.outcome.routes.map((k) => ids.get(k)!) };
      await tx.insert(schema.rules, {
        name: rule.name,
        priority: rule.priority,
        condition: rule.condition,
        outcome,
      });
      addedRules++;
    }
    return { routes: addedRoutes, rules: addedRules };
  });
}
