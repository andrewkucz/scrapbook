/**
 * Destinations (ADR 0009): config that sends a record or URL to an action. A destination is
 * an action id + an account + a JSONata mapping. Every send is an `action_runs` row (the job
 * log) and runs as the `destinations.send` pg-boss job; failures marked retryable are retried
 * with backoff. Destinations never classify (ADR 0010): they do what they're told.
 */
import {
  type Credential,
  MappingError,
  compileMapping,
  evaluateMapping,
  placeholderCredential,
  requestJson,
  suggestMapping as suggestFromSchema,
  toCurl,
  validateActionInput,
} from "@scrapbook/connectors";
import type { Destination, Run } from "@scrapbook/contract";
import { schema } from "@scrapbook/db";
import type { FieldDef } from "@scrapbook/fields";
import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";

import { AccountCredentialResolver, type StoredCredential } from "./accounts";
import { type IntegrationDeps, findAction } from "./connectors";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { type JobRuntime, defineJob } from "./jobs";
import { getRecord } from "./records";
import type { WorkspaceScope } from "./scope";
import type { SecretBox } from "./secrets";
import { WeaverError } from "./weaver";

export const DESTINATION_SEND_JOB = "destinations.send";
/** pg-boss retries after the first attempt. */
export const SEND_RETRY_LIMIT = 3;

export type DestinationDeps = IntegrationDeps & { box: SecretBox; jobs?: JobRuntime };

type DestinationRow = typeof schema.destinations.$inferSelect;
type RunRow = typeof schema.actionRuns.$inferSelect;

// ---------- Mapping context ----------

/** What a mapping sees. `url` is the sent URL, or the record's first URL field. */
export type MappingContext = {
  url: string | null;
  record: {
    id: string;
    title: string | null;
    type: { id: string; key: string; name: string } | null;
    data: Record<string, unknown>;
    relations: Record<string, { id: string; title: string | null }[]>;
    createdAt: string;
    updatedAt: string;
  } | null;
  workspace: { key: string; name: string };
  /** Set when a digest is being sent (ADR 0028): rendered tiles plus a Markdown `text`. */
  digest?: Record<string, unknown>;
};

export async function mappingContext(
  scope: WorkspaceScope,
  target: { recordId?: string | null; url?: string | null },
): Promise<MappingContext> {
  const [ws] = await scope.db
    .select({ key: schema.workspaces.key, name: schema.workspaces.name })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, scope.workspaceId));
  let url = target.url ?? null;
  let record: MappingContext["record"] = null;
  if (target.recordId) {
    const item = await getRecord(scope, target.recordId);
    const type = item.typeId ? await scope.findById(schema.typeDefs, item.typeId) : null;
    if (!url) {
      const urlField = (type?.fields as FieldDef[] | undefined)?.find(
        (f) => f.kind === "url" && typeof item.data[f.key] === "string",
      );
      url = urlField ? (item.data[urlField.key] as string) : null;
    }
    record = {
      id: item.id,
      title: item.title,
      type: type ? { id: type.id, key: type.key, name: type.name } : null,
      data: item.data,
      relations: Object.fromEntries(
        Object.entries(item.relations).map(([k, refs]) => [
          k,
          refs.map((r) => ({ id: r.id, title: r.title })),
        ]),
      ),
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  }
  return { url, record, workspace: { key: ws!.key, name: ws!.name } };
}

// ---------- CRUD ----------

async function toDestinations(
  scope: WorkspaceScope,
  rows: DestinationRow[],
  deps: IntegrationDeps = {},
): Promise<Destination[]> {
  const accountIds = rows.flatMap((r) => (r.accountId ? [r.accountId] : []));
  const accounts = accountIds.length
    ? await scope.findMany(schema.accounts, { where: inArray(schema.accounts.id, accountIds) })
    : [];
  const ids = rows.map((r) => r.id);
  const lastRuns = ids.length
    ? await scope.db
        .selectDistinctOn([schema.actionRuns.destinationId], {
          destinationId: schema.actionRuns.destinationId,
          id: schema.actionRuns.id,
          status: schema.actionRuns.status,
          createdAt: schema.actionRuns.createdAt,
        })
        .from(schema.actionRuns)
        .where(scope.where(schema.actionRuns, inArray(schema.actionRuns.destinationId, ids)))
        .orderBy(schema.actionRuns.destinationId, desc(schema.actionRuns.createdAt))
    : [];
  const out: Destination[] = [];
  for (const row of rows) {
    const found = await findAction(scope, row.actionId, deps).catch(() => null);
    const account = accounts.find((a) => a.id === row.accountId);
    const last = lastRuns.find((r) => r.destinationId === row.id);
    let action: Destination["action"] = null;
    if (found) {
      const { input: _i, output: _o, ...summary } = found.action;
      action = summary;
    }
    out.push({
      id: row.id,
      name: row.name,
      actionId: row.actionId,
      action,
      provider: row.actionId.split(":")[1] ?? "",
      accountId: row.accountId,
      accountLabel: account?.label ?? null,
      mapping: row.mapping,
      resultMap: row.resultMap,
      typeId: row.typeId,
      requireApproval: row.requireApproval,
      lastRun: last
        ? { id: last.id, status: last.status, createdAt: last.createdAt.toISOString() }
        : null,
      updatedAt: row.updatedAt.toISOString(),
    });
  }
  return out;
}

async function requireDestination(scope: WorkspaceScope, id: string): Promise<DestinationRow> {
  const row = await scope.findById(schema.destinations, id);
  if (!row) throw new NotFoundError("Destination not found");
  return row;
}

export async function listDestinations(
  scope: WorkspaceScope,
  filter: { typeId?: string } = {},
  deps: IntegrationDeps = {},
): Promise<Destination[]> {
  const rows = await scope.findMany(schema.destinations, {
    orderBy: asc(schema.destinations.name),
  });
  // A type filter keeps destinations for that type plus the ones offered for everything.
  const shown = filter.typeId
    ? rows.filter((r) => r.typeId === null || r.typeId === filter.typeId)
    : rows;
  return toDestinations(scope, shown, deps);
}

export async function getDestination(
  scope: WorkspaceScope,
  id: string,
  deps: IntegrationDeps = {},
): Promise<Destination> {
  const [d] = await toDestinations(scope, [await requireDestination(scope, id)], deps);
  return d!;
}

type DestinationInput = {
  name: string;
  actionId: string;
  accountId?: string | null;
  mapping: string;
  resultMap?: string | null;
  typeId?: string | null;
  requireApproval?: boolean;
};

function checkExpression(field: string, expr: string) {
  try {
    compileMapping(expr);
  } catch (e) {
    const err = e as MappingError;
    const at = err.position === undefined ? "" : ` (at character ${err.position})`;
    throw new ValidationError(`The ${field} isn't valid JSONata: ${err.message}${at}`, [
      { field, message: err.message },
    ]);
  }
}

async function checkDestination(
  scope: WorkspaceScope,
  input: DestinationInput,
  deps: IntegrationDeps,
) {
  const found = await findAction(scope, input.actionId, deps);
  if (!found) {
    throw new ValidationError(`Unknown action "${input.actionId}"`, [
      { field: "actionId", message: "No connector in this workspace offers this action" },
    ]);
  }
  if (input.accountId) {
    const account = await scope.findById(schema.accounts, input.accountId);
    if (!account)
      throw new ValidationError("Account not found", [
        { field: "accountId", message: "Not found" },
      ]);
    if (account.provider !== found.connector.provider) {
      throw new ValidationError(
        `Account "${account.label}" is for ${account.provider}, but this action is on ${found.connector.provider}`,
        [{ field: "accountId", message: "Wrong provider" }],
      );
    }
  }
  if (input.typeId && !(await scope.findById(schema.typeDefs, input.typeId))) {
    throw new ValidationError("Type not found", [{ field: "typeId", message: "Not found" }]);
  }
  checkExpression("mapping", input.mapping);
  if (input.resultMap) checkExpression("resultMap", input.resultMap);
}

function destinationValues(input: DestinationInput) {
  return {
    name: input.name,
    actionId: input.actionId,
    accountId: input.accountId ?? null,
    mapping: input.mapping,
    resultMap: input.resultMap || null,
    typeId: input.typeId ?? null,
    requireApproval: input.requireApproval ?? true,
  };
}

export async function createDestination(
  scope: WorkspaceScope,
  input: DestinationInput,
  deps: IntegrationDeps = {},
): Promise<Destination> {
  await checkDestination(scope, input, deps);
  const row = await scope.insert(schema.destinations, destinationValues(input));
  return getDestination(scope, row.id);
}

export async function updateDestination(
  scope: WorkspaceScope,
  id: string,
  input: DestinationInput,
  deps: IntegrationDeps = {},
): Promise<Destination> {
  await requireDestination(scope, id);
  await checkDestination(scope, input, deps);
  await scope.update(schema.destinations, id, destinationValues(input));
  return getDestination(scope, id);
}

/** Past runs keep their log; they just lose the link to the destination. */
export async function deleteDestination(scope: WorkspaceScope, id: string): Promise<boolean> {
  await requireDestination(scope, id);
  const [pending] = await scope.db
    .select({ n: count() })
    .from(schema.actionRuns)
    .where(
      scope.where(
        schema.actionRuns,
        and(
          eq(schema.actionRuns.destinationId, id),
          inArray(schema.actionRuns.status, ["queued", "running", "retrying"]),
        ),
      ),
    );
  if (pending?.n) throw new ConflictError("This destination has runs in progress");
  await scope.delete(schema.destinations, id);
  return true;
}

export async function suggestMapping(
  scope: WorkspaceScope,
  actionId: string,
  deps: IntegrationDeps = {},
): Promise<string> {
  const found = await findAction(scope, actionId, deps);
  if (!found) throw new NotFoundError(`Unknown action "${actionId}"`);
  return suggestFromSchema(found.action.input);
}

// ---------- Preview ----------

type Issue = { path: string; message: string };

async function mapInput(
  scope: WorkspaceScope,
  actionId: string,
  mapping: string,
  context: MappingContext,
  deps: IntegrationDeps = {},
): Promise<{ input: unknown; issues: Issue[] }> {
  let input: unknown = null;
  try {
    input = await evaluateMapping(mapping, context);
  } catch (e) {
    return { input: null, issues: [{ path: "mapping", message: (e as Error).message }] };
  }
  const found = await findAction(scope, actionId, deps);
  if (!found) return { input, issues: [{ path: "actionId", message: "Unknown action" }] };
  return { input, issues: validateActionInput(found.action.input, input) };
}

export async function previewMapping(
  scope: WorkspaceScope,
  input: { actionId: string; mapping: string; recordId?: string | null; url?: string | null },
  deps: IntegrationDeps = {},
): Promise<{ context: MappingContext; input: unknown; issues: Issue[]; ok: boolean }> {
  const context = await mappingContext(scope, input);
  const mapped = await mapInput(scope, input.actionId, input.mapping, context, deps);
  return { context, ...mapped, ok: mapped.issues.length === 0 };
}

/** What a destination's mapping makes of a given context (digest previews). */
export async function mapForDestination(
  scope: WorkspaceScope,
  destinationId: string,
  context: MappingContext,
  deps: IntegrationDeps = {},
): Promise<{ input: unknown; issues: Issue[] }> {
  const dest = await requireDestination(scope, destinationId);
  return mapInput(scope, dest.actionId, dest.mapping, context, deps);
}

/**
 * What a stored credential looks like on the wire, for placeholders: a Weaver OAuth account is a
 * bearer token, a Weaver website login a session (its cookies are added by the proxy).
 */
function placeholderSource(stored: StoredCredential): Credential {
  if (stored.type !== "weaver") return stored;
  return stored.kind === "oauth"
    ? { type: "oauth2", accessToken: "", scopes: [] }
    : { type: "session", connectionId: stored.connectionId, domains: [] };
}

/** "Copy as curl": the request a send would make, with the secret replaced by placeholders. */
export async function renderCurl(
  scope: WorkspaceScope,
  input: { id: string; recordId?: string | null; url?: string | null },
  deps: DestinationDeps,
): Promise<{
  curl: string | null;
  request: ReturnType<typeof requestJson> | null;
  issues: Issue[];
}> {
  const dest = await requireDestination(scope, input.id);
  const context = await mappingContext(scope, input);
  const mapped = await mapInput(scope, dest.actionId, dest.mapping, context, deps);
  if (mapped.issues.length) return { curl: null, request: null, issues: mapped.issues };
  const found = (await findAction(scope, dest.actionId, deps))!;
  let credential: Credential = { type: "none" };
  if (dest.accountId) {
    // Only the credential's shape is used; its secret never leaves the box.
    const account = await scope.findById(schema.accounts, dest.accountId);
    const stored =
      account && account.credentialType !== "retired"
        ? deps.box.open<StoredCredential>(account.credentials)
        : null;
    if (stored) credential = placeholderCredential(placeholderSource(stored));
  }
  const built = await found.provider.buildRequest(dest.actionId, mapped.input, credential);
  if (!built.ok) return { curl: null, request: null, issues: [{ path: "", message: built.error }] };
  return { curl: toCurl(built.request), request: requestJson(built.request), issues: [] };
}

// ---------- Runs ----------

type LogEntry = { at: string; attempt: number; message: string };

function toRun(
  row: RunRow,
  names: { destination?: string | null; record?: string | null } = {},
): Run {
  const trigger = row.trigger as {
    kind?: string;
    url?: string | null;
    via?: Run["trigger"]["via"];
  };
  return {
    id: row.id,
    destinationId: row.destinationId,
    destinationName: names.destination ?? null,
    actionId: row.actionId,
    provider: row.provider,
    accountId: row.accountId,
    recordId: row.recordId,
    recordTitle: names.record ?? null,
    trigger: {
      kind: trigger.kind === "url" || trigger.kind === "digest" ? trigger.kind : "record",
      url: trigger.url ?? null,
      via: trigger.via ?? null,
    },
    status: row.status as Run["status"],
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    input: row.input ?? null,
    output: row.output ?? null,
    error: row.error,
    httpStatus: row.httpStatus,
    ref: row.refId ? { id: row.refId, url: row.refUrl } : null,
    log: row.log as LogEntry[],
    jobId: row.jobId,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    durationMs: row.durationMs,
  };
}

async function toRuns(scope: WorkspaceScope, rows: RunRow[]): Promise<Run[]> {
  const destIds = [...new Set(rows.flatMap((r) => (r.destinationId ? [r.destinationId] : [])))];
  const recordIds = [...new Set(rows.flatMap((r) => (r.recordId ? [r.recordId] : [])))];
  const [dests, recs] = await Promise.all([
    destIds.length
      ? scope.findMany(schema.destinations, { where: inArray(schema.destinations.id, destIds) })
      : [],
    recordIds.length
      ? scope.findMany(schema.records, { where: inArray(schema.records.id, recordIds) })
      : [],
  ]);
  return rows.map((r) =>
    toRun(r, {
      destination: dests.find((d) => d.id === r.destinationId)?.name ?? r.destinationName,
      record: recs.find((x) => x.id === r.recordId)?.title,
    }),
  );
}

export async function listRuns(
  scope: WorkspaceScope,
  filter: {
    destinationId?: string;
    recordId?: string;
    provider?: string;
    status?: string;
    limit?: number;
    offset?: number;
  } = {},
): Promise<{ items: Run[]; total: number }> {
  const r = schema.actionRuns;
  const where = and(
    filter.destinationId ? eq(r.destinationId, filter.destinationId) : undefined,
    filter.recordId ? eq(r.recordId, filter.recordId) : undefined,
    filter.provider ? eq(r.provider, filter.provider) : undefined,
    filter.status ? eq(r.status, filter.status) : undefined,
  );
  const [rows, [total]] = await Promise.all([
    scope.findMany(r, {
      where,
      orderBy: desc(r.createdAt),
      limit: filter.limit ?? 50,
      offset: filter.offset ?? 0,
    }),
    scope.db.select({ n: count() }).from(r).where(scope.where(r, where)),
  ]);
  return { items: await toRuns(scope, rows), total: total?.n ?? 0 };
}

export async function getRun(scope: WorkspaceScope, id: string): Promise<Run> {
  const row = await scope.findById(schema.actionRuns, id);
  if (!row) throw new NotFoundError("Run not found");
  const [run] = await toRuns(scope, [row]);
  return run!;
}

async function enqueue(scope: WorkspaceScope, runId: string, deps: DestinationDeps) {
  if (deps.jobs) {
    const jobId = await deps.jobs.send(DESTINATION_SEND_JOB, {
      workspaceId: scope.workspaceId,
      runId,
    });
    await scope.update(schema.actionRuns, runId, { jobId });
    return;
  }
  // No job runtime (tests, scripts): run every attempt inline, without backoff.
  for (;;) {
    try {
      await executeRun(scope, runId, deps);
      return;
    } catch (e) {
      if (!(e instanceof RetryableRunError)) throw e;
    }
  }
}

/** Queues a send. Exactly one of `recordId` and `url` is normally given; both is allowed. */
export async function sendToDestination(
  scope: WorkspaceScope,
  input: {
    id: string;
    recordId?: string | null;
    url?: string | null;
    /** The inbox item whose decision started this send; a final failure flags it. */
    inboxItemId?: string | null;
    /** The automation trigger that started it. */
    via?: { kind: "inbox" | "trigger" | "digest"; id: string; name: string | null } | null;
    /** A rendered digest; mappings see it as `digest`. */
    digest?: Record<string, unknown> | null;
  },
  deps: DestinationDeps,
): Promise<Run> {
  const dest = await requireDestination(scope, input.id);
  if (!input.recordId && !input.url && !input.digest) {
    throw new ValidationError("Send a record or a URL");
  }
  if (input.recordId) await getRecord(scope, input.recordId);
  const row = await scope.insert(schema.actionRuns, {
    destinationId: dest.id,
    destinationName: dest.name,
    actionId: dest.actionId,
    provider: dest.actionId.split(":")[1] ?? "",
    accountId: dest.accountId,
    recordId: input.recordId ?? null,
    inboxItemId: input.inboxItemId ?? null,
    triggerId: input.via?.kind === "trigger" ? input.via.id : null,
    trigger: {
      ...(input.recordId
        ? { kind: "record", url: input.url ?? null }
        : input.digest
          ? { kind: "digest", url: null, digest: input.digest }
          : { kind: "url", url: input.url }),
      ...(input.via ? { via: input.via } : {}),
    },
    maxAttempts: SEND_RETRY_LIMIT + 1,
  });
  await enqueue(scope, row.id, deps);
  return getRun(scope, row.id);
}

/** Re-queues a failed run with a fresh set of attempts. */
export async function retryRun(
  scope: WorkspaceScope,
  id: string,
  deps: DestinationDeps,
): Promise<Run> {
  const row = await scope.findById(schema.actionRuns, id);
  if (!row) throw new NotFoundError("Run not found");
  if (row.status !== "failed") throw new ConflictError("Only failed runs can be retried");
  // A manual retry starts a fresh round of attempts; the log keeps the earlier ones.
  const log = [
    ...(row.log as LogEntry[]),
    { at: new Date().toISOString(), attempt: row.attempts, message: "Retried by hand" },
  ];
  await scope.update(schema.actionRuns, id, {
    status: "queued",
    attempts: 0,
    maxAttempts: SEND_RETRY_LIMIT + 1,
    log,
    error: null,
    httpStatus: null,
    finishedAt: null,
  });
  await enqueue(scope, id, deps);
  return getRun(scope, id);
}

/** Thrown to make pg-boss retry the job (with backoff). */
export class RetryableRunError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetryableRunError";
  }
}

function stateStore(scope: WorkspaceScope, key: string) {
  const t = schema.connectorState;
  return {
    async get<T>(k: string): Promise<T | null> {
      const [row] = await scope.findMany(t, {
        where: and(eq(t.scope, key), eq(t.key, k)),
        limit: 1,
      });
      return (row?.value as T | undefined) ?? null;
    },
    async put<T>(k: string, value: T): Promise<void> {
      await scope.db
        .insert(t)
        .values({ workspaceId: scope.workspaceId, scope: key, key: k, value })
        .onConflictDoUpdate({
          target: [t.workspaceId, t.scope, t.key],
          set: { value, updatedAt: sql`now()` },
        });
    },
  };
}

/**
 * One attempt of a run. Final outcomes are written to the row; a retryable failure with
 * attempts left marks it `retrying` and throws `RetryableRunError` so the job is retried.
 */
export async function executeRun(
  scope: WorkspaceScope,
  runId: string,
  deps: DestinationDeps,
): Promise<Run> {
  const run = await scope.findById(schema.actionRuns, runId);
  if (!run) throw new NotFoundError("Run not found");
  if (run.status === "succeeded" || run.status === "failed") return getRun(scope, runId);

  const attempt = run.attempts + 1;
  const started = new Date();
  const log = [...(run.log as LogEntry[])];
  const note = (message: string) => log.push({ at: new Date().toISOString(), attempt, message });
  await scope.update(schema.actionRuns, runId, {
    status: "running",
    attempts: attempt,
    startedAt: run.startedAt ?? started,
  });

  const finish = async (patch: Partial<typeof schema.actionRuns.$inferInsert>): Promise<Run> => {
    const finishedAt = new Date();
    await scope.update(schema.actionRuns, runId, {
      ...patch,
      log,
      finishedAt: patch.status === "retrying" ? null : finishedAt,
      durationMs: finishedAt.getTime() - started.getTime(),
    });
    return getRun(scope, runId);
  };
  const fail = async (
    error: string,
    extra: Partial<typeof schema.actionRuns.$inferInsert> = {},
  ) => {
    note(`Failed: ${error}`);
    const out = await finish({ status: "failed", error, ...extra });
    // ADR 0010: a destination failure flags the inbox item (likely misclassified); it can be
    // decided again from triage.
    if (run.inboxItemId) {
      await scope.update(schema.inboxItems, run.inboxItemId, {
        status: "failed",
        error: `Sending to "${run.destinationName ?? "the destination"}" failed: ${error}`,
      });
    }
    return out;
  };

  const dest = run.destinationId
    ? await scope.findById(schema.destinations, run.destinationId)
    : null;
  if (!dest) return fail("The destination was deleted");

  let context: MappingContext;
  try {
    const trigger = run.trigger as { url?: string | null; digest?: Record<string, unknown> };
    context = await mappingContext(scope, { recordId: run.recordId, url: trigger.url });
    if (trigger.digest) context = { ...context, digest: trigger.digest };
  } catch (e) {
    return fail(e instanceof NotFoundError ? "The record was deleted" : (e as Error).message);
  }

  const found = await findAction(scope, dest.actionId, deps);
  if (!found) return fail(`The action "${dest.actionId}" no longer exists`);
  const mapped = await mapInput(scope, dest.actionId, dest.mapping, context, deps);
  if (mapped.issues.length) {
    const detail = mapped.issues.map((i) => (i.path ? `${i.path} ${i.message}` : i.message));
    return fail(`The mapping's output doesn't fit the action: ${detail.join("; ")}`, {
      input: mapped.input,
    });
  }

  let credential: Credential = { type: "none" };
  if (dest.accountId) {
    try {
      const resolver = new AccountCredentialResolver(scope, deps.box, deps.weaver);
      credential = await resolver.resolve({
        workspaceId: scope.workspaceId,
        provider: found.connector.provider,
        accountId: dest.accountId,
      });
    } catch (e) {
      const error = `Couldn't read the account's credential: ${(e as Error).message}`;
      // Scrape Weaver down, or a token refresh the provider turned away for now: try again.
      if (e instanceof WeaverError && e.retryable && attempt < run.maxAttempts) {
        note(`Will retry: ${error}`);
        await finish({ status: "retrying", error, input: mapped.input });
        throw new RetryableRunError(error);
      }
      return fail(error, { input: mapped.input });
    }
  }

  note(`Attempt ${attempt} of ${run.maxAttempts}`);
  const result = await found.provider.invoke(dest.actionId, mapped.input, {
    credential,
    idempotencyKey: run.id,
    signal: AbortSignal.timeout(90_000),
    state: stateStore(scope, `${dest.accountId ?? "-"}:${dest.actionId}`),
    log: (message) => note(message),
  });

  if (!result.ok) {
    const canRetry = result.retryable && attempt < run.maxAttempts;
    if (canRetry) {
      note(`Will retry: ${result.error}`);
      await finish({
        status: "retrying",
        error: result.error,
        httpStatus: result.status ?? null,
        input: mapped.input,
      });
      throw new RetryableRunError(result.error);
    }
    return fail(result.error, { httpStatus: result.status ?? null, input: mapped.input });
  }

  let ref = result.ref ? { id: result.ref.id, url: result.ref.url ?? null } : null;
  if (dest.resultMap) {
    try {
      const mappedRef = await evaluateMapping(dest.resultMap, {
        output: result.output,
        input: mapped.input,
        record: context.record,
        url: context.url,
      });
      const r = mappedRef as { id?: unknown; url?: unknown } | null;
      if (r && (typeof r.id === "string" || typeof r.id === "number")) {
        ref = { id: String(r.id), url: typeof r.url === "string" ? r.url : null };
      }
    } catch (e) {
      note(`Result mapping failed: ${(e as Error).message}`);
    }
  }
  if (ref && run.recordId) {
    await scope.db
      .insert(schema.externalRefs)
      .values({
        workspaceId: scope.workspaceId,
        recordId: run.recordId,
        provider: found.connector.provider,
        externalId: ref.id,
        url: ref.url,
        origin: "action",
      })
      .onConflictDoNothing();
  }
  note(ref ? `Created ${ref.id}` : "Done");
  if (run.inboxItemId) {
    // A retried send that now succeeds clears the item's failure.
    const item = await scope.findById(schema.inboxItems, run.inboxItemId);
    if (item?.runId === run.id && item.status === "failed") {
      await scope.update(schema.inboxItems, item.id, { status: "done", error: null });
    }
  }
  return finish({
    status: "succeeded",
    error: null,
    httpStatus: null,
    input: mapped.input,
    output: result.output ?? null,
    refId: ref?.id ?? null,
    refUrl: ref?.url ?? null,
  });
}

export function destinationSendJob(
  scopeFor: (workspaceId: string) => WorkspaceScope,
  deps: Omit<DestinationDeps, "jobs">,
  opts: { retryDelay?: number } = {},
) {
  return defineJob<{ workspaceId: string; runId: string }, { status: string }>({
    name: DESTINATION_SEND_JOB,
    retryLimit: SEND_RETRY_LIMIT,
    retryDelay: opts.retryDelay ?? 30,
    retryBackoff: true,
    handler: async (job) => {
      const run = await executeRun(scopeFor(job.data.workspaceId), job.data.runId, deps);
      return { status: run.status };
    },
  });
}
