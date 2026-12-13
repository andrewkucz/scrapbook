import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";

/**
 * The selected workspace, sent as `x-workspace-id` on every RPC call (ADR 0014).
 * `null` lets the server pick the caller's first workspace.
 */
const KEY = "scrapbook_workspace";

let current: string | null = SecureStore.getItem(KEY);
const listeners = new Set<() => void>();

export function getWorkspaceId(): string | null {
  return current;
}

export function setWorkspaceId(id: string | null): void {
  if (id === current) return;
  current = id;
  if (id) SecureStore.setItem(KEY, id);
  else void SecureStore.deleteItemAsync(KEY);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useWorkspaceId(): string | null {
  return useSyncExternalStore(subscribe, getWorkspaceId);
}
