/**
 * The outcome note for automatic enrichment on capture (ADR 0027), as the record screen shows
 * it. Mirrors the web's `enrichmentNote`.
 */
import type { EnrichmentOutcome } from "@scrapbook/contract";

export type EnrichmentNote = {
  tone: "applied" | "skipped" | "failed";
  text: string;
  /** A skip the user can resolve by picking a match themselves. */
  canPick: boolean;
};

/** Field names for keys, in the given order; keys without a field (e.g. removed) as they are. */
function fieldNames(keys: string[], fields: { key: string; name: string }[]): string[] {
  const byKey = new Map(fields.map((f) => [f.key, f.name]));
  return keys.map((k) => byKey.get(k) ?? k);
}

/** One line per outcome, e.g. "Filled from Lookup: Title, Year". */
export function enrichmentNote(
  outcome: EnrichmentOutcome,
  fields: { key: string; name: string }[],
): EnrichmentNote {
  switch (outcome.status) {
    case "applied": {
      const names = fieldNames(outcome.changed ?? [], fields);
      return {
        tone: "applied",
        text: names.length
          ? `Filled from ${outcome.name}: ${names.join(", ")}`
          : `${outcome.name}: nothing to fill`,
        canPick: false,
      };
    }
    case "skipped": {
      const reason = outcome.reason ?? "skipped";
      const canPick = /possible matches/.test(reason);
      return {
        tone: "skipped",
        text: canPick ? `${outcome.name}: ${reason} — tap to pick` : `${outcome.name}: ${reason}`,
        canPick,
      };
    }
    case "failed":
      return {
        tone: "failed",
        text: `${outcome.name} failed: ${outcome.reason ?? "unknown error"}`,
        canPick: false,
      };
  }
}
