import { router } from "expo-router";
import { useEffect } from "react";
import { AppState } from "react-native";

import { capturedItem, flushCaptures, ingestSharedPayloads } from "./capture-queue";
import { orpc, queryClient } from "./orpc";

function refreshInbox() {
  void queryClient.invalidateQueries({ queryKey: orpc.inbox.key() });
}

/**
 * Picks up shares from the share extension whenever the app comes to the foreground, queues
 * them, and sends the queue (on launch, on foreground and after sign-in). A share that reached
 * the server opens its inbox item with a "Saved to inbox" note; one that didn't waits in the
 * inbox list. `signedIn` is null while the session is still loading.
 */
export function useShareReceiver(signedIn: boolean | null): void {
  useEffect(() => {
    if (signedIn === null) return;
    if (!signedIn) {
      // Still copy shares out of the extension's single slot so a second one can't replace it.
      ingestSharedPayloads();
      const sub = AppState.addEventListener("change", (state) => {
        if (state === "active") ingestSharedPayloads();
      });
      return () => sub.remove();
    }

    async function receive() {
      const shared = ingestSharedPayloads();
      await flushCaptures();
      refreshInbox();
      if (!shared) return;
      const item = capturedItem(shared);
      // Back to the existing inbox screen (if any) first, so shares don't stack screens.
      router.navigate("/inbox");
      if (item) router.push({ pathname: "/inbox/[id]", params: { id: item.id, saved: "1" } });
    }

    void receive();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void receive();
    });
    return () => sub.remove();
  }, [signedIn]);
}
