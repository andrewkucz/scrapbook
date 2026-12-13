import type { InboxItem } from "@scrapbook/contract";
import * as SecureStore from "expo-secure-store";
import * as Sharing from "expo-sharing";
import { useSyncExternalStore } from "react";

import { authClient } from "./auth-client";
import { errorMessage } from "./errors";
import { client } from "./orpc";

/**
 * Captures waiting to reach the server (ADR 0005: captures never fail). Anything shared into
 * the app, or pasted, is written here first and removed only once `inbox.capture` succeeds, so
 * a share made offline or before sign-in is retried on the next app open or sign-in.
 *
 * The share extension (expo-sharing) keeps only the latest share in the App Group, so shares are
 * copied out of it right away.
 */
export interface PendingCapture {
  id: string;
  url: string | null;
  text: string | null;
  source: Record<string, unknown>;
  createdAt: string;
  attempts: number;
  lastError: string | null;
}

const KEY = "scrapbook_capture_queue";
const MAX_TEXT = 20_000;
const MAX_URL = 4_000;

function load(): PendingCapture[] {
  try {
    const raw = SecureStore.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as PendingCapture[]) : [];
  } catch {
    return [];
  }
}

let queue: PendingCapture[] = load();
const listeners = new Set<() => void>();

function save(next: PendingCapture[]): void {
  queue = next;
  if (next.length) SecureStore.setItem(KEY, JSON.stringify(next));
  else void SecureStore.deleteItemAsync(KEY);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Captures not yet on the server, oldest first. */
export function usePendingCaptures(): PendingCapture[] {
  return useSyncExternalStore(subscribe, () => queue);
}

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Queues a capture and returns its queue id. Nothing is sent yet; call `flushCaptures`. */
export function enqueueCapture(input: {
  url?: string | null;
  text?: string | null;
  source: Record<string, unknown>;
}): string | null {
  const url = input.url?.trim().slice(0, MAX_URL) || null;
  const text = input.text?.trim().slice(0, MAX_TEXT) || null;
  if (!url && !text) return null;
  const id = newId();
  save([
    ...queue,
    {
      id,
      url,
      text,
      source: input.source,
      createdAt: new Date().toISOString(),
      attempts: 0,
      lastError: null,
    },
  ]);
  return id;
}

export function removePendingCapture(id: string): void {
  save(queue.filter((p) => p.id !== id));
}

/**
 * Moves whatever the share extension handed over into the queue, then clears it. One share
 * becomes one capture: the shared URL, plus any shared text (e.g. a caption) that isn't just
 * the URL again.
 */
export function ingestSharedPayloads(): string | null {
  let payloads: Sharing.SharePayload[];
  try {
    payloads = Sharing.getSharedPayloads();
  } catch {
    return null;
  }
  if (payloads.length === 0) return null;
  const url = payloads.find((p) => p.shareType === "url" && p.value)?.value ?? null;
  const text =
    payloads
      .filter((p) => p.shareType === "text" && p.value && p.value.trim() !== url)
      .map((p) => p.value.trim())
      .join("\n") || null;
  const id = enqueueCapture({ url, text, source: { kind: "share", platform: "ios" } });
  // Only clear once the share is safely in our own queue.
  Sharing.clearSharedPayloads();
  return id;
}

let flushing: Promise<void> = Promise.resolve();
/** Items created per queue id, so a caller can find the item for a capture it queued. */
const created = new Map<string, InboxItem>();

/**
 * Sends queued captures, oldest first; calls run one after another. Does nothing while signed
 * out. A failed capture stays queued with its error.
 */
export function flushCaptures(): Promise<void> {
  flushing = flushing.then(doFlush, doFlush);
  return flushing;
}

/** The inbox item a queued capture became, once `flushCaptures` has sent it. */
export function capturedItem(queueId: string): InboxItem | undefined {
  return created.get(queueId);
}

async function doFlush(): Promise<void> {
  if (!(await authClient.getCookie())) return;
  // `save` replaces the array, so this walks a snapshot.
  for (const pending of queue) {
    if (!queue.some((p) => p.id === pending.id)) continue;
    try {
      const item = await client.inbox.capture({
        url: pending.url,
        text: pending.text,
        source: pending.source,
      });
      created.set(pending.id, item);
      removePendingCapture(pending.id);
    } catch (e) {
      save(
        queue.map((p) =>
          p.id === pending.id ? { ...p, attempts: p.attempts + 1, lastError: errorMessage(e) } : p,
        ),
      );
    }
  }
}
