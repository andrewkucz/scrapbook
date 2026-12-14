/**
 * Automatic enrichment on capture (ADR 0027). When a capture or an accepted proposal
 * creates a record, enrichers of its type with `auto` on run as a background job: search,
 * pick (`single`: only an unambiguous match; `first`: the top one), then apply the default
 * choices (empty fields, or everything if the enricher overwrites). Capture never waits on
 * it and never fails because of it; the outcome is noted on `records.source.enrichment`.
 */
import { schema } from "@scrapbook/db";
import { and, asc, eq, ne } from "drizzle-orm";

import type { EnrichmentOutcome, RecordItem } from "@scrapbook/contract";

import type { DestinationDeps } from "./destinations";
import { type EnrichDeps, applyEnrichment, searchEnrichment } from "./enrichers";
import { type JobRuntime, defineJob } from "./jobs";
import type { WorkspaceScope } from "./scope";
import { fireTriggers } from "./triggers";

export const AUTO_ENRICH_JOB = "enrichers.auto";

/** `changed`: field keys that changed (`applied`); `reason`: why it was skipped or failed. */
export type AutoEnrichOutcome = EnrichmentOutcome;

async function autoEnrichers(scope: WorkspaceScope, typeId: string) {
  return scope.findMany(schema.enrichers, {
    where: and(eq(schema.enrichers.typeId, typeId), ne(schema.enrichers.auto, "off")),
    orderBy: asc(schema.enrichers.createdAt),
  });
}

/** Queues the job when the record's type has an auto enricher. Never throws. */
export async function queueAutoEnrich(
  scope: WorkspaceScope,
  jobs: JobRuntime | undefined,
  record: Pick<RecordItem, "id" | "typeId">,
): Promise<string | null> {
  if (!jobs || !record.typeId) return null;
  try {
    if (!(await autoEnrichers(scope, record.typeId)).length) return null;
    return await jobs.send(AUTO_ENRICH_JOB, {
      workspaceId: scope.workspaceId,
      recordId: record.id,
    });
  } catch {
    return null;
  }
}

/** Runs every auto enricher of the record's type in order; each sees the previous result. */
export async function autoEnrichRecord(
  scope: WorkspaceScope,
  recordId: string,
  deps: EnrichDeps & Partial<DestinationDeps>,
): Promise<AutoEnrichOutcome[]> {
  const row = await scope.findById(schema.records, recordId);
  if (!row?.typeId || row.deletedAt) return [];
  const outcomes: AutoEnrichOutcome[] = [];
  for (const e of await autoEnrichers(scope, row.typeId)) {
    const base = { enricherId: e.id, name: e.name };
    const at = () => new Date().toISOString();
    try {
      const { candidates } = await searchEnrichment(scope, { id: e.id, recordId }, deps);
      const pick =
        e.auto === "first" || e.kind === "scrapeloom"
          ? candidates[0]
          : candidates.length === 1
            ? candidates[0]
            : undefined;
      if (!pick) {
        outcomes.push({
          ...base,
          status: "skipped",
          reason: candidates.length ? `${candidates.length} possible matches` : "No match found",
          at: at(),
        });
        continue;
      }
      const { before, after, changed } = await applyEnrichment(
        scope,
        { id: e.id, recordId, candidate: pick },
        deps,
      );
      outcomes.push({ ...base, status: "applied", changed, at: at() });
      if (changed.length && deps.box) {
        await fireTriggers(scope, before, after, { box: deps.box, jobs: deps.jobs });
      }
    } catch (err) {
      outcomes.push({ ...base, status: "failed", reason: (err as Error).message, at: at() });
    }
  }
  const latest = await scope.findById(schema.records, recordId);
  if (latest && outcomes.length) {
    await scope.update(schema.records, recordId, {
      source: { ...latest.source, enrichment: outcomes },
    });
  }
  return outcomes;
}

export function autoEnrichJob(
  scopeFor: (workspaceId: string) => WorkspaceScope,
  deps: EnrichDeps & Partial<DestinationDeps>,
) {
  return defineJob<{ workspaceId: string; recordId: string }, AutoEnrichOutcome[]>({
    name: AUTO_ENRICH_JOB,
    retryLimit: 0,
    handler: async (job) =>
      autoEnrichRecord(scopeFor(job.data.workspaceId), job.data.recordId, deps),
  });
}
