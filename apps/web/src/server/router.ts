import { implement, ORPCError } from "@orpc/server";
import { WORKSPACE_COOKIE, WORKSPACE_HEADER, contract } from "@scrapbook/contract";
import {
  DEFAULT_CLASSIFIER_MODEL,
  DEFAULT_SITES_MODEL,
  createTrigger,
  deleteTrigger,
  fireTriggers,
  listTriggers,
  listEnrichers,
  getEnricher,
  createEnricher,
  updateEnricher,
  deleteEnricher,
  TYPE_TEMPLATES,
  addTypeFromTemplate,
  enricherPresets,
  searchEnrichment,
  previewEnrichment,
  applyEnrichment,
  refreshEnrichment,
  listImporters,
  getImporter,
  createImporter,
  updateImporter,
  deleteImporter,
  inspectImportFile,
  previewImport,
  startImport,
  listImportRuns,
  getImportRun,
  listExporters,
  getExporter,
  createExporter,
  updateExporter,
  deleteExporter,
  previewExport,
  runExporter,
  EXPORT_TEMPLATES,
  listWorkspaceExports,
  startWorkspaceExport,
  deleteWorkspaceExport,
  listAgentTokens,
  createAgentToken,
  deleteAgentToken,
  listViews,
  getView,
  createView,
  updateView,
  deleteView,
  reorderViews,
  rankRecords,
  renderCurl,
  testTrigger,
  updateTrigger,
  dismissRuleSuggestion,
  getEval,
  listEvals,
  ruleSuggestions,
  sightings,
  startEval,
  addStarterRoutes,
  captureInboxItem,
  createRoute,
  createRule,
  decideInboxItem,
  deleteInboxItem,
  deleteRoute,
  deleteRule,
  getInboxItem,
  inboxStats,
  listDecisions,
  listInbox,
  listRoutes,
  listRules,
  moveInboxItem,
  reprocessInboxItem,
  ruleContextFor,
  suggestRecordMap,
  testRules,
  updateRoute,
  updateRule,
  ConflictError,
  createAccount,
  createConnector,
  createDestination,
  deleteAccount,
  deleteConnector,
  deleteDestination,
  getConnector,
  getDestination,
  getRun,
  listAccounts,
  listConnectorActions,
  listConnectors,
  listDestinations,
  listRuns,
  previewMapping,
  reloadConnector,
  setConnectorOAuth,
  startOAuth,
  retryRun,
  sendToDestination,
  suggestMapping,
  updateAccount,
  updateConnector,
  updateDestination,
  NotFoundError,
  ValidationError,
  createRecord,
  createTrait,
  createType,
  createWorkspace,
  databaseReachable,
  deleteRecord,
  deleteTrait,
  createDigest,
  deleteDigest,
  listDigests,
  previewDigest,
  sendDigest,
  updateDigest,
  receiveEmail,
  restoreWorkspace,
  applyTraitDiff,
  createTile,
  deleteTile,
  listTiles,
  outdatedTraits,
  previewTile,
  renderDashboard,
  reorderTiles,
  traitDiff,
  updateTile,
  deleteType,
  getRecord,
  getType,
  lastHeartbeatAt,
  listRecords,
  listTraits,
  listTypes,
  listWorkspaces,
  pingJob,
  previewKindChange,
  resolveWorkspace,
  updateRecord,
  updateTrait,
  updateType,
  updateWorkspace,
  listBridgeTokens,
  createBridgeToken,
  deleteBridgeToken,
  tryBridge,
  listSites,
  getSite,
  createSite,
  updateSite,
  deleteSite,
  listSiteVersions,
  saveSiteVersion,
  activateSiteVersion,
  deleteSiteVersion,
  siteAccounts,
  startSiteRun,
  proposeSiteDefinition,
  checkAccountSession,
  forgetSession,
  listSiteRuns,
  getSiteRun,
  controlSiteRun,
  getWorkspaceMap,
  listSiteCapabilities,
  saveCapabilityVersion,
  activateCapabilityVersion,
  retireCapabilityVersion,
  deleteCapabilityVersion,
  testCapabilityVersion,
  capabilityCurl,
  proposeSiteCapability,
} from "@scrapbook/core";
import type { Workspace } from "@scrapbook/core";
import { BridgeError } from "@scrapbook/sites/protocol";

import type { RequestContext } from "./context";
import { FeedbackError, fileFeedbackIssue } from "./feedback";

const os = implement(contract).$context<RequestContext>();

/** Maps domain errors from @scrapbook/core to API errors. */
const base = os.use(async ({ next }) => {
  try {
    return await next();
  } catch (e) {
    if (e instanceof NotFoundError) throw new ORPCError("NOT_FOUND", { message: e.message });
    if (e instanceof ConflictError) throw new ORPCError("CONFLICT", { message: e.message });
    if (e instanceof ValidationError) {
      throw new ORPCError("BAD_REQUEST", { message: e.message, data: { issues: e.issues } });
    }
    // The bridge answered with an error (page didn't load, blocked domain, timed out).
    if (e instanceof BridgeError) {
      throw new ORPCError("BAD_GATEWAY", { message: e.message, data: { code: e.code } });
    }
    throw e;
  }
});

/** Requires a session (cookie, bearer or `x-api-key`). */
const authed = base.use(async ({ context, next }) => {
  const user = context.session?.user;
  if (!user) throw new ORPCError("UNAUTHORIZED");
  return next({ context: { user } });
});

/** Resolves the workspace the call acts in. Every kernel query goes through `context.scope`. */
const scoped = authed.use(async ({ context, next }) => {
  const header = context.headers.get(WORKSPACE_HEADER);
  const cookie = readCookie(context.headers, WORKSPACE_COOKIE);
  // An explicit header must be valid; a stale cookie (e.g. another user's) falls back.
  const resolved =
    (await resolveWorkspace(context.db, context.user.id, header ?? cookie)) ??
    (header ? null : await resolveWorkspace(context.db, context.user.id, null));
  if (!resolved) throw new ORPCError("NOT_FOUND", { message: "Unknown workspace" });
  return next({ context: { workspace: resolved.workspace, scope: resolved.scope } });
});

function readCookie(headers: Headers, name: string): string | null {
  for (const part of (headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

const toWorkspace = (w: Workspace) => ({
  id: w.id,
  key: w.key,
  name: w.name,
  icon: w.icon,
  settings: w.settings,
});

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

const enrichDeps = (context: RequestContext) => ({
  box: context.box,
  fetch: context.webFetch,
  bridges: context.bridges,
});
const importDeps = (context: RequestContext) => ({
  box: context.box,
  jobs: context.jobs,
  fetch: context.webFetch,
  bridges: context.bridges,
});
/** Site capabilities (ADR 0035): the session's box, the bridge for browser ones, web fetch. */
const capabilityDeps = (context: RequestContext) => ({
  box: context.box,
  bridges: context.bridges,
  fetch: context.webFetch,
});

/** What the inbox needs from the request: job runtime, credentials box, LLM, web fetch. */
const inboxDeps = (context: RequestContext) => ({
  box: context.box,
  jobs: context.jobs,
  llm: context.llm,
  webFetch: context.webFetch,
});

export const router = os.router({
  system: {
    health: base.system.health.handler(async ({ context: { db, jobs } }) => {
      const dbOk = await databaseReachable(db);
      const heartbeat = dbOk ? await lastHeartbeatAt(db) : null;
      return {
        ok: dbOk && jobs.isStarted,
        db: dbOk,
        jobs: { running: jobs.isStarted, lastHeartbeatAt: iso(heartbeat) },
      };
    }),
    ping: scoped.system.ping.handler(async ({ input, context }) => {
      const jobId = await context.jobs.send(pingJob.name, {
        workspaceId: context.workspace.id,
        message: input.message,
      });
      return { jobId };
    }),
    job: scoped.system.job.handler(async ({ input, context }) => {
      const job = await context.jobs.getJob(pingJob.name, input.id, context.workspace.id);
      if (!job) throw new ORPCError("NOT_FOUND");
      return {
        id: job.id,
        name: job.name,
        state: job.state,
        retryCount: job.retryCount,
        output: job.output ?? null,
        createdOn: iso(job.createdOn)!,
        completedOn: iso(job.completedOn),
      };
    }),
  },
  me: {
    get: scoped.me.get.handler(async ({ context }) => {
      const all = await listWorkspaces(context.db, context.user.id);
      return {
        user: { id: context.user.id, name: context.user.name, email: context.user.email },
        workspaces: all.map(toWorkspace),
        currentWorkspaceId: context.workspace.id,
        ai: {
          configured: !!context.llm,
          model: context.classifierModel ?? DEFAULT_CLASSIFIER_MODEL,
          sitesModel: context.sitesModel ?? DEFAULT_SITES_MODEL,
        },
      };
    }),
  },
  workspaces: {
    list: authed.workspaces.list.handler(async ({ context }) =>
      (await listWorkspaces(context.db, context.user.id)).map(toWorkspace),
    ),
    create: authed.workspaces.create.handler(async ({ input, context }) =>
      toWorkspace(await createWorkspace(context.db, context.user.id, input)),
    ),
    update: authed.workspaces.update.handler(async ({ input: { id, ...patch }, context }) =>
      toWorkspace(await updateWorkspace(context.db, context.user.id, id, patch)),
    ),
    restore: authed.workspaces.restore.handler(async ({ input, context }) => {
      const result = await restoreWorkspace(
        context.db,
        context.user.id,
        new Uint8Array(await input.file.arrayBuffer()),
        { name: input.name },
      );
      return { ...result, workspace: toWorkspace(result.workspace) };
    }),
  },
  traits: {
    list: scoped.traits.list.handler(({ context }) => listTraits(context.scope)),
    create: scoped.traits.create.handler(({ input, context }) => createTrait(context.scope, input)),
    update: scoped.traits.update.handler(({ input: { id, ...rest }, context }) =>
      updateTrait(context.scope, id, rest),
    ),
    delete: scoped.traits.delete.handler(async ({ input, context }) => ({
      ok: await deleteTrait(context.scope, input.id),
    })),
    outdated: scoped.traits.outdated.handler(({ context }) => outdatedTraits(context.scope)),
    diff: scoped.traits.diff.handler(({ input, context }) => traitDiff(context.scope, input)),
    applyDiff: scoped.traits.applyDiff.handler(({ input, context }) =>
      applyTraitDiff(context.scope, context.workspace, input, context.jobs),
    ),
  },
  digests: {
    list: scoped.digests.list.handler(({ context }) => listDigests(context.scope)),
    create: scoped.digests.create.handler(({ input, context }) =>
      createDigest(context.scope, input),
    ),
    update: scoped.digests.update.handler(({ input: { id, ...rest }, context }) =>
      updateDigest(context.scope, id, rest),
    ),
    delete: scoped.digests.delete.handler(async ({ input, context }) => ({
      ok: await deleteDigest(context.scope, input.id),
    })),
    preview: scoped.digests.preview.handler(({ input, context }) =>
      previewDigest(context.scope, input.id, inboxDeps(context)),
    ),
    send: scoped.digests.send.handler(({ input, context }) =>
      sendDigest(context.scope, input.id, inboxDeps(context)),
    ),
  },
  dashboard: {
    tiles: scoped.dashboard.tiles.handler(({ context }) => listTiles(context.scope)),
    create: scoped.dashboard.create.handler(({ input, context }) =>
      createTile(context.scope, input),
    ),
    update: scoped.dashboard.update.handler(({ input: { id, ...rest }, context }) =>
      updateTile(context.scope, id, rest),
    ),
    delete: scoped.dashboard.delete.handler(async ({ input, context }) => ({
      ok: await deleteTile(context.scope, input.id),
    })),
    reorder: scoped.dashboard.reorder.handler(({ input, context }) =>
      reorderTiles(context.scope, input.ids),
    ),
    render: scoped.dashboard.render.handler(({ input, context }) =>
      renderDashboard(context.scope, input),
    ),
    preview: scoped.dashboard.preview.handler(({ input: { timeZone, ...tile }, context }) =>
      previewTile(context.scope, tile, { timeZone }),
    ),
  },
  types: {
    list: scoped.types.list.handler(({ context }) => listTypes(context.scope, context.workspace)),
    templates: scoped.types.templates.handler(() => TYPE_TEMPLATES),
    addTemplate: scoped.types.addTemplate.handler(({ input, context }) =>
      addTypeFromTemplate(context.scope, context.workspace, input.key),
    ),
    get: scoped.types.get.handler(({ input, context }) =>
      getType(context.scope, context.workspace, input.id),
    ),
    create: scoped.types.create.handler(({ input, context }) =>
      createType(context.scope, context.workspace, input),
    ),
    update: scoped.types.update.handler(({ input, context }) =>
      updateType(context.scope, context.workspace, input, context.jobs),
    ),
    previewKindChange: scoped.types.previewKindChange.handler(({ input, context }) =>
      previewKindChange(context.scope, input.id, input.fieldId, input.toField),
    ),
    delete: scoped.types.delete.handler(async ({ input, context }) => ({
      ok: await deleteType(context.scope, context.workspace, input.id),
    })),
  },
  records: {
    list: scoped.records.list.handler(({ input, context }) => listRecords(context.scope, input)),
    get: scoped.records.get.handler(({ input, context }) => getRecord(context.scope, input.id)),
    create: scoped.records.create.handler(async ({ input, context }) => {
      const record = await createRecord(context.scope, { ...input, source: { kind: "api" } });
      await fireTriggers(context.scope, null, record, inboxDeps(context));
      return record;
    }),
    update: scoped.records.update.handler(async ({ input, context }) => {
      const before = await getRecord(context.scope, input.id);
      const record = await updateRecord(context.scope, input.id, input.data);
      await fireTriggers(context.scope, before, record, inboxDeps(context));
      return record;
    }),
    delete: scoped.records.delete.handler(async ({ input, context }) => ({
      ok: await deleteRecord(context.scope, input.id),
    })),
    rank: scoped.records.rank.handler(async ({ input, context }) => {
      const changed = await rankRecords(context.scope, input);
      for (const { before, after } of changed) {
        await fireTriggers(context.scope, before, after, inboxDeps(context));
      }
      return { updated: changed.length };
    }),
  },
  connectors: {
    list: scoped.connectors.list.handler(({ context }) => listConnectors(context.scope)),
    get: scoped.connectors.get.handler(({ input, context }) =>
      getConnector(context.scope, input.id),
    ),
    create: scoped.connectors.create.handler(({ input, context }) =>
      createConnector(context.scope, input),
    ),
    update: scoped.connectors.update.handler(({ input: { id, ...input }, context }) =>
      updateConnector(context.scope, id, input),
    ),
    reload: scoped.connectors.reload.handler(({ input, context }) =>
      reloadConnector(context.scope, input.id),
    ),
    delete: scoped.connectors.delete.handler(async ({ input, context }) => ({
      ok: await deleteConnector(context.scope, input.id),
    })),
    setOAuth: scoped.connectors.setOAuth.handler(async ({ input, context }) => {
      await setConnectorOAuth(context.scope, context.box, input.id, input.oauth);
      return getConnector(context.scope, input.id);
    }),
    actions: scoped.connectors.actions.handler(({ input, context }) =>
      listConnectorActions(context.scope, input.id),
    ),
  },
  accounts: {
    list: scoped.accounts.list.handler(({ input, context }) =>
      listAccounts(context.scope, context.box, input),
    ),
    create: scoped.accounts.create.handler(({ input, context }) =>
      createAccount(context.scope, context.box, input),
    ),
    update: scoped.accounts.update.handler(({ input: { id, ...input }, context }) =>
      updateAccount(context.scope, context.box, id, input),
    ),
    startOAuth: scoped.accounts.startOAuth.handler(({ input, context }) =>
      startOAuth(context.scope, context.box, {
        ...input,
        userId: context.user.id,
        appUrl: context.appUrl,
      }),
    ),
    delete: scoped.accounts.delete.handler(async ({ input, context }) => ({
      ok: await deleteAccount(context.scope, input.id),
    })),
  },
  destinations: {
    list: scoped.destinations.list.handler(({ input, context }) =>
      listDestinations(context.scope, input),
    ),
    get: scoped.destinations.get.handler(({ input, context }) =>
      getDestination(context.scope, input.id),
    ),
    create: scoped.destinations.create.handler(({ input, context }) =>
      createDestination(context.scope, input),
    ),
    update: scoped.destinations.update.handler(({ input: { id, ...input }, context }) =>
      updateDestination(context.scope, id, input),
    ),
    delete: scoped.destinations.delete.handler(async ({ input, context }) => ({
      ok: await deleteDestination(context.scope, input.id),
    })),
    suggestMapping: scoped.destinations.suggestMapping.handler(async ({ input, context }) => ({
      mapping: await suggestMapping(context.scope, input.actionId),
    })),
    preview: scoped.destinations.preview.handler(({ input, context }) =>
      previewMapping(context.scope, input),
    ),
    curl: scoped.destinations.curl.handler(({ input, context }) =>
      renderCurl(context.scope, input, { box: context.box, bridges: context.bridges }),
    ),
    send: scoped.destinations.send.handler(({ input, context }) =>
      sendToDestination(context.scope, input, { box: context.box, jobs: context.jobs }),
    ),
  },
  runs: {
    list: scoped.runs.list.handler(({ input, context }) => listRuns(context.scope, input)),
    get: scoped.runs.get.handler(({ input, context }) => getRun(context.scope, input.id)),
    retry: scoped.runs.retry.handler(({ input, context }) =>
      retryRun(context.scope, input.id, { box: context.box, jobs: context.jobs }),
    ),
  },
  routes: {
    list: scoped.routes.list.handler(({ context }) => listRoutes(context.scope)),
    create: scoped.routes.create.handler(({ input, context }) => createRoute(context.scope, input)),
    update: scoped.routes.update.handler(({ input: { id, ...input }, context }) =>
      updateRoute(context.scope, id, input),
    ),
    delete: scoped.routes.delete.handler(async ({ input, context }) => ({
      ok: await deleteRoute(context.scope, input.id),
    })),
    suggestRecordMap: scoped.routes.suggestRecordMap.handler(async ({ input, context }) => ({
      mapping: await suggestRecordMap(context.scope, input.typeId),
    })),
    addStarter: scoped.routes.addStarter.handler(({ context }) => addStarterRoutes(context.scope)),
  },
  rules: {
    list: scoped.rules.list.handler(({ context }) => listRules(context.scope)),
    create: scoped.rules.create.handler(({ input, context }) => createRule(context.scope, input)),
    update: scoped.rules.update.handler(({ input: { id, ...input }, context }) =>
      updateRule(context.scope, id, input),
    ),
    delete: scoped.rules.delete.handler(async ({ input, context }) => ({
      ok: await deleteRule(context.scope, input.id),
    })),
    suggestions: scoped.rules.suggestions.handler(({ context }) => ruleSuggestions(context.scope)),
    dismissSuggestion: scoped.rules.dismissSuggestion.handler(async ({ input, context }) => {
      await dismissRuleSuggestion(context.scope, input.key);
      return { ok: true };
    }),
    test: scoped.rules.test.handler(async ({ input, context }) =>
      testRules(context.scope, await ruleContextFor(context.scope, input), input.condition),
    ),
  },
  inbox: {
    capture: scoped.inbox.capture.handler(({ input, context }) =>
      captureInboxItem(context.scope, input, inboxDeps(context)),
    ),
    email: authed.inbox.email.handler(({ input, context }) =>
      receiveEmail(
        context.db,
        context.user.id,
        input,
        inboxDeps(context),
        context.headers.get(WORKSPACE_HEADER),
      ),
    ),
    list: scoped.inbox.list.handler(({ input, context }) => listInbox(context.scope, input)),
    get: scoped.inbox.get.handler(({ input, context }) => getInboxItem(context.scope, input.id)),
    decide: scoped.inbox.decide.handler(({ input, context }) =>
      decideInboxItem(context.scope, input.id, input.decision, {
        ...inboxDeps(context),
        remember: input.remember,
      }),
    ),
    move: scoped.inbox.move.handler(async ({ input, context }) => {
      const moved = await moveInboxItem(
        context.db,
        context.user.id,
        context.scope,
        input.id,
        input.workspaceId,
        inboxDeps(context),
      );
      return moved.item;
    }),
    reprocess: scoped.inbox.reprocess.handler(({ input, context }) =>
      reprocessInboxItem(context.scope, input.id, inboxDeps(context)),
    ),
    delete: scoped.inbox.delete.handler(async ({ input, context }) => ({
      ok: await deleteInboxItem(context.scope, input.id),
    })),
    stats: scoped.inbox.stats.handler(({ context }) => inboxStats(context.scope)),
    sightings: scoped.inbox.sightings.handler(({ input, context }) =>
      sightings(context.scope, input.id),
    ),
  },
  decisions: {
    list: scoped.decisions.list.handler(({ input, context }) =>
      listDecisions(context.scope, input),
    ),
  },
  triggers: {
    list: scoped.triggers.list.handler(({ input, context }) => listTriggers(context.scope, input)),
    create: scoped.triggers.create.handler(({ input, context }) =>
      createTrigger(context.scope, input),
    ),
    update: scoped.triggers.update.handler(({ input: { id, ...input }, context }) =>
      updateTrigger(context.scope, id, input),
    ),
    delete: scoped.triggers.delete.handler(async ({ input, context }) => ({
      ok: await deleteTrigger(context.scope, input.id),
    })),
    test: scoped.triggers.test.handler(({ input, context }) => testTrigger(context.scope, input)),
  },
  enrichers: {
    list: scoped.enrichers.list.handler(({ input, context }) =>
      listEnrichers(context.scope, input),
    ),
    get: scoped.enrichers.get.handler(({ input, context }) => getEnricher(context.scope, input.id)),
    create: scoped.enrichers.create.handler(({ input, context }) =>
      createEnricher(context.scope, input),
    ),
    update: scoped.enrichers.update.handler(({ input: { id, ...input }, context }) =>
      updateEnricher(context.scope, id, input),
    ),
    delete: scoped.enrichers.delete.handler(async ({ input, context }) => ({
      ok: await deleteEnricher(context.scope, input.id),
    })),
    presets: scoped.enrichers.presets.handler(() => enricherPresets()),
    search: scoped.enrichers.search.handler(({ input, context }) =>
      searchEnrichment(context.scope, input, enrichDeps(context)),
    ),
    preview: scoped.enrichers.preview.handler(({ input, context }) =>
      previewEnrichment(context.scope, input, enrichDeps(context)),
    ),
    apply: scoped.enrichers.apply.handler(async ({ input, context }) => {
      const r = await applyEnrichment(context.scope, input, enrichDeps(context));
      if (r.changed.length)
        await fireTriggers(context.scope, r.before, r.after, inboxDeps(context));
      return { recordId: r.after.id, changed: r.changed };
    }),
    refresh: scoped.enrichers.refresh.handler(async ({ input, context }) => {
      const r = await refreshEnrichment(context.scope, input, enrichDeps(context));
      if (r.changed.length)
        await fireTriggers(context.scope, r.before, r.after, inboxDeps(context));
      return { recordId: r.after.id, changed: r.changed };
    }),
  },
  importers: {
    list: scoped.importers.list.handler(({ context }) => listImporters(context.scope)),
    get: scoped.importers.get.handler(({ input, context }) => getImporter(context.scope, input.id)),
    create: scoped.importers.create.handler(({ input, context }) =>
      createImporter(context.scope, input),
    ),
    update: scoped.importers.update.handler(({ input: { id, ...input }, context }) =>
      updateImporter(context.scope, id, input),
    ),
    delete: scoped.importers.delete.handler(async ({ input, context }) => ({
      ok: await deleteImporter(context.scope, input.id),
    })),
    inspect: scoped.importers.inspect.handler(({ input, context }) =>
      inspectImportFile(context.scope, input, importDeps(context)),
    ),
    preview: scoped.importers.preview.handler(({ input, context }) =>
      previewImport(context.scope, input, importDeps(context)),
    ),
    run: scoped.importers.run.handler(({ input, context }) =>
      startImport(context.scope, input, importDeps(context)),
    ),
    runs: scoped.importers.runs.handler(({ input, context }) =>
      listImportRuns(context.scope, input.id),
    ),
    getRun: scoped.importers.getRun.handler(({ input, context }) =>
      getImportRun(context.scope, input.id),
    ),
  },
  exporters: {
    list: scoped.exporters.list.handler(({ context }) => listExporters(context.scope)),
    get: scoped.exporters.get.handler(({ input, context }) => getExporter(context.scope, input.id)),
    create: scoped.exporters.create.handler(({ input, context }) =>
      createExporter(context.scope, input),
    ),
    update: scoped.exporters.update.handler(({ input: { id, ...input }, context }) =>
      updateExporter(context.scope, id, input),
    ),
    delete: scoped.exporters.delete.handler(async ({ input, context }) => ({
      ok: await deleteExporter(context.scope, input.id),
    })),
    templates: scoped.exporters.templates.handler(() => EXPORT_TEMPLATES),
    preview: scoped.exporters.preview.handler(({ input, context }) =>
      previewExport(context.scope, input),
    ),
    run: scoped.exporters.run.handler(({ input, context }) => runExporter(context.scope, input.id)),
  },
  exports: {
    list: scoped.exports.list.handler(({ context }) => listWorkspaceExports(context.scope)),
    create: scoped.exports.create.handler(({ context }) =>
      startWorkspaceExport(context.scope, { exportDir: context.exportDir, jobs: context.jobs }),
    ),
    delete: scoped.exports.delete.handler(async ({ input, context }) => ({
      ok: await deleteWorkspaceExport(context.scope, input.id, context.exportDir),
    })),
  },
  agents: {
    tokens: scoped.agents.tokens.handler(({ context }) => listAgentTokens(context.scope)),
    createToken: scoped.agents.createToken.handler(({ input, context }) =>
      createAgentToken(context.scope, context.user.id, input),
    ),
    deleteToken: scoped.agents.deleteToken.handler(async ({ input, context }) => ({
      ok: await deleteAgentToken(context.scope, input.id),
    })),
  },
  bridge: {
    status: scoped.bridge.status.handler(({ context }) =>
      context.bridges.status(context.scope.workspaceId),
    ),
    tokens: scoped.bridge.tokens.handler(({ context }) => listBridgeTokens(context.scope)),
    createToken: scoped.bridge.createToken.handler(({ input, context }) =>
      createBridgeToken(context.scope, context.user.id, input),
    ),
    deleteToken: scoped.bridge.deleteToken.handler(async ({ input, context }) => ({
      ok: await deleteBridgeToken(context.scope, input.id, context.bridges),
    })),
    try: scoped.bridge.try.handler(({ input, context }) =>
      tryBridge(context.bridges, context.scope.workspaceId, input.url),
    ),
  },
  sites: {
    list: scoped.sites.list.handler(({ context }) => listSites(context.scope)),
    get: scoped.sites.get.handler(({ input, context }) => getSite(context.scope, input.id)),
    create: scoped.sites.create.handler(({ input, context }) => createSite(context.scope, input)),
    update: scoped.sites.update.handler(({ input: { id, ...input }, context }) =>
      updateSite(context.scope, id, input),
    ),
    delete: scoped.sites.delete.handler(async ({ input, context }) => ({
      ok: await deleteSite(context.scope, input.id),
    })),
    versions: scoped.sites.versions.handler(({ input, context }) =>
      listSiteVersions(context.scope, input.id),
    ),
    saveVersion: scoped.sites.saveVersion.handler(({ input, context }) =>
      saveSiteVersion(context.scope, input.id, {
        definition: input.definition,
        note: input.note,
        source: "manual",
      }),
    ),
    activateVersion: scoped.sites.activateVersion.handler(({ input, context }) =>
      activateSiteVersion(context.scope, input.id, input.versionId, { force: input.force }),
    ),
    deleteVersion: scoped.sites.deleteVersion.handler(async ({ input, context }) => ({
      ok: await deleteSiteVersion(context.scope, input.id, input.versionId),
    })),
    accounts: scoped.sites.accounts.handler(({ input, context }) =>
      siteAccounts(context.scope, context.box, input.id),
    ),
    inspect: scoped.sites.inspect.handler(({ input, context }) =>
      startSiteRun(
        context.scope,
        { siteId: input.id, kind: "inspect", useAi: input.useAi },
        { jobs: context.jobs, bridges: context.bridges },
      ),
    ),
    propose: scoped.sites.propose.handler(({ input, context }) =>
      proposeSiteDefinition(
        context.scope,
        input.id,
        { runId: input.runId, versionId: input.versionId },
        { llm: context.sitesLlm },
      ),
    ),
    signIn: scoped.sites.signIn.handler(({ input, context }) =>
      startSiteRun(
        context.scope,
        {
          siteId: input.id,
          kind: "login",
          accountId: input.accountId,
          versionId: input.versionId,
          mode: input.mode,
        },
        { jobs: context.jobs, bridges: context.bridges },
      ),
    ),
    checkSession: scoped.sites.checkSession.handler(({ input, context }) =>
      checkAccountSession(context.scope, input.id, input.accountId, {
        box: context.box,
        bridges: context.bridges,
        fetch: context.webFetch,
      }),
    ),
    forgetSession: scoped.sites.forgetSession.handler(async ({ input, context }) => ({
      ok: await forgetSession(context.scope, input.id, input.accountId),
    })),
    runs: scoped.sites.runs.handler(({ input, context }) => listSiteRuns(context.scope, input.id)),
    run: scoped.sites.run.handler(({ input, context }) => getSiteRun(context.scope, input.runId)),
    controlRun: scoped.sites.controlRun.handler(({ input, context }) =>
      controlSiteRun(context.scope, input.runId, input.action),
    ),
    capabilities: scoped.sites.capabilities.handler(({ input, context }) =>
      listSiteCapabilities(context.scope, input.id),
    ),
    saveCapability: scoped.sites.saveCapability.handler(({ input, context }) =>
      saveCapabilityVersion(context.scope, input.id, {
        definition: input.definition,
        note: input.note,
        source: "manual",
      }),
    ),
    activateCapability: scoped.sites.activateCapability.handler(({ input, context }) =>
      activateCapabilityVersion(context.scope, input.id, input.versionId, { force: input.force }),
    ),
    retireCapability: scoped.sites.retireCapability.handler(({ input, context }) =>
      retireCapabilityVersion(context.scope, input.id, input.versionId),
    ),
    deleteCapability: scoped.sites.deleteCapability.handler(async ({ input, context }) => ({
      ok: await deleteCapabilityVersion(context.scope, input.id, input.versionId),
    })),
    testCapability: scoped.sites.testCapability.handler(({ input, context }) =>
      testCapabilityVersion(
        context.scope,
        {
          siteId: input.id,
          versionId: input.versionId,
          accountId: input.accountId,
          input: input.input,
          confirm: input.confirm,
        },
        capabilityDeps(context),
      ),
    ),
    capabilityCurl: scoped.sites.capabilityCurl.handler(({ input, context }) =>
      capabilityCurl(context.scope, {
        siteId: input.id,
        versionId: input.versionId,
        input: input.input,
      }),
    ),
    record: scoped.sites.record.handler(({ input, context }) =>
      startSiteRun(
        context.scope,
        {
          siteId: input.id,
          kind: "record",
          accountId: input.accountId,
          url: input.url,
          useAi: input.useAi,
        },
        { jobs: context.jobs, bridges: context.bridges },
      ),
    ),
    proposeCapability: scoped.sites.proposeCapability.handler(({ input, context }) =>
      proposeSiteCapability(
        context.scope,
        input.id,
        { runId: input.runId, versionId: input.versionId },
        { llm: context.sitesLlm },
      ),
    ),
  },
  views: {
    list: scoped.views.list.handler(({ input, context }) => listViews(context.scope, input.typeId)),
    get: scoped.views.get.handler(({ input, context }) => getView(context.scope, input.id)),
    create: scoped.views.create.handler(({ input, context }) => createView(context.scope, input)),
    update: scoped.views.update.handler(({ input: { id, ...input }, context }) =>
      updateView(context.scope, id, input),
    ),
    delete: scoped.views.delete.handler(async ({ input, context }) => ({
      ok: await deleteView(context.scope, input.id),
    })),
    reorder: scoped.views.reorder.handler(({ input, context }) =>
      reorderViews(context.scope, input.typeId, input.ids),
    ),
  },
  evals: {
    list: scoped.evals.list.handler(({ context }) => listEvals(context.scope)),
    get: scoped.evals.get.handler(({ input, context }) => getEval(context.scope, input.id)),
    start: scoped.evals.start.handler(({ input, context }) =>
      startEval(context.scope, input, { llm: context.llm, jobs: context.jobs }),
    ),
  },
  map: {
    get: scoped.map.get.handler(({ context }) =>
      getWorkspaceMap(context.scope, context.workspace, { aiConfigured: !!context.llm }),
    ),
  },
  feedback: {
    create: authed.feedback.create.handler(async ({ input, context }) => {
      if (!context.feedback) {
        throw new ORPCError("PRECONDITION_FAILED", {
          message: "Feedback isn't set up: add GITHUB_FEEDBACK_TOKEN on the server.",
        });
      }
      try {
        return await fileFeedbackIssue(context.feedback, input.message, input.context);
      } catch (e) {
        if (e instanceof FeedbackError) throw new ORPCError("BAD_GATEWAY", { message: e.message });
        throw e;
      }
    }),
  },
});

export type Router = typeof router;
