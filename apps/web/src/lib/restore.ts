/**
 * Pure helpers for restoring a workspace export (ADR 0026).
 */
import { formatBytes } from "./transfer";

/** The API's limit for a restore upload (`workspaces.restore`). */
export const MAX_RESTORE_BYTES = 200 * 1024 * 1024;

export const RESTORE_ACCEPT = ".zip,.json,application/zip,application/json";

/** Why a picked file can't be restored, or null when it's fine to send. */
export function restoreFileProblem(file: { name: string; size: number }): string | null {
  if (!/\.(zip|json)$/i.test(file.name)) {
    return `${file.name} isn't a .zip export or a workspace.json.`;
  }
  if (file.size === 0) return `${file.name} is empty.`;
  if (file.size > MAX_RESTORE_BYTES) {
    return `${file.name} is ${formatBytes(file.size)}; the limit is ${formatBytes(MAX_RESTORE_BYTES)}.`;
  }
  return null;
}

/** "dashboardTiles" → "dashboard tiles". */
function words(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
}

/** Restored counts as "12 records", "3 types", …: records first, then by name; zeros left out. */
export function restoreCounts(counts: Record<string, number>): string[] {
  return Object.entries(counts)
    .filter(([, n]) => n > 0)
    .sort(([a], [b]) => (a === "records" ? -1 : b === "records" ? 1 : a.localeCompare(b)))
    .map(([k, n]) => {
      const label = words(k);
      return `${n} ${n === 1 ? label.replace(/s$/, "") : label}`;
    });
}
