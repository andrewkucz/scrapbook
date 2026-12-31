import { useSyncExternalStore } from "react";

import { browserTimeZone } from "./digests";

const noop = () => () => {};

/**
 * The viewer's time zone. The server can't know it, so SSR and hydration use `fallback` and
 * the browser's zone takes over right after, without a hydration mismatch.
 */
export function useTimeZone(fallback: string): string {
  return useSyncExternalStore(noop, browserTimeZone, () => fallback);
}
