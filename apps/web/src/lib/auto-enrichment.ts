/**
 * Pure helpers for automatic enrichment on capture (ADR 0027): the enricher's `auto` setting
 * and the outcome note on a record.
 */
import type { EnricherAuto, EnrichmentOutcome } from "@scrapbook/contract";

export const AUTO_MODES: { value: EnricherAuto; label: string; short: string }[] = [
  { value: "off", label: "Only when I click Look up", short: "Off" },
  { value: "single", label: "On capture, when there's exactly one match", short: "One match" },
  { value: "first", label: "On capture, take the top match", short: "Top match" },
];

/** The short label of an auto mode, for the enrichers list. */
export function autoModeLabel(auto: EnricherAuto | undefined): string {
  return AUTO_MODES.find((m) => m.value === (auto ?? "off"))?.short ?? "Off";
}

/** Field names for keys, in the given order; keys without a field (e.g. removed) as they are. */
export function fieldNames(keys: string[], fields: { key: string; name: string }[]): string[] {
  const byKey = new Map(fields.map((f) => [f.key, f.name]));
  return keys.map((k) => byKey.get(k) ?? k);
}

export type EnrichmentNote = {
  tone: "applied" | "skipped" | "failed";
  text: string;
  /** For a skip the user can resolve by picking a match: the words that open the Enrich flow. */
  pick?: string;
};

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
      };
    }
    case "skipped": {
      const reason = outcome.reason ?? "skipped";
      return {
        tone: "skipped",
        text: `${outcome.name}: ${reason}`,
        ...(/possible matches/.test(reason) ? { pick: "use Look up to pick" } : {}),
      };
    }
    case "failed":
      return {
        tone: "failed",
        text: `${outcome.name} failed: ${outcome.reason ?? "unknown error"}`,
      };
  }
}
