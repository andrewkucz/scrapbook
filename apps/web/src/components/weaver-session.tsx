import type { WeaverSession, WeaverSessionStarted } from "@scrapbook/contract";
import { Alert, AlertDescription } from "@scrapbook/ui/components/alert";
import { Button, buttonVariants } from "@scrapbook/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@scrapbook/ui/components/dialog";
import { ExternalLink, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { client } from "@/utils/orpc";

const SETTLED = new Set(["completed", "declined", "failed", "expired", "cancelled"]);
/** Polls are at least this far apart, even when the server answers at once. */
const MIN_POLL_MS = 2000;
/** After a failed poll, wait this long, doubling each time up to `MAX_RETRY_MS`. */
const RETRY_MS = 2000;
const MAX_RETRY_MS = 30_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Active = {
  started: WeaverSessionStarted;
  poll: (sessionId: string) => Promise<WeaverSession>;
  done?: (session: WeaverSession) => unknown;
};

/**
 * Hands the person to Scrape Weaver (ADR 0039) and waits for the result: every flow (connecting
 * the workspace, connecting, adding or signing in accounts) happens on Weaver's page. `start`
 * opens a tab right away, while it's still a click (so it isn't blocked as a pop-up), points it
 * at the session's page, and shows the "Waiting for Scrape Weaver" dialog until the session
 * settles. Closing the dialog before then cancels the session. Render `dialog` once.
 */
export function useWeaverSession() {
  const [active, setActive] = useState<Active | null>(null);
  const [error, setError] = useState<string | null>(null);

  const start = useCallback(
    async (
      begin: () => Promise<WeaverSessionStarted>,
      poll: Active["poll"],
      done?: Active["done"],
    ) => {
      const tab = window.open("", "_blank");
      setError(null);
      try {
        const started = await begin();
        if (tab) {
          tab.opener = null;
          tab.location.href = started.url;
        } else {
          window.open(started.url, "_blank", "noreferrer");
        }
        setActive({ started, poll, done });
        return started;
      } catch (e) {
        tab?.close();
        setError(errorMessage(e));
        throw e;
      }
    },
    [],
  );

  const dialog = active ? (
    <WeaverSessionDialog
      key={active.started.sessionId}
      {...active}
      onClose={() => setActive(null)}
    />
  ) : null;
  return { start, dialog, error };
}

/** Polls a pairing session (`weaver.pair`). */
export const pollPairing = (sessionId: string) =>
  client.weaver.status({ sessionId }).then((s) => s.session!);

/** Polls a connect session (`accounts.connect`); completed ones have linked their accounts. */
export const pollConnect = (sessionId: string) => client.accounts.connectStatus({ sessionId });

function statusLine(session: WeaverSession | null): string {
  switch (session?.status ?? "pending") {
    case "pending":
      return "Waiting for you in Scrape Weaver…";
    case "working":
      return "Signing in…";
    case "waiting":
      return `Needs you in Scrape Weaver${session?.waitingFor ? `: ${session.waitingFor}` : ""}.`;
    case "completed": {
      const n = session?.accounts.length ?? 0;
      if (n) {
        return `Done: ${session!.accounts.map((a) => a.label).join(", ")} ${n === 1 ? "is" : "are"} ready here.`;
      }
      return session?.skipped.length ? "Nothing was added." : "Done.";
    }
    case "declined":
      return "It was declined in Scrape Weaver.";
    case "failed":
      return `It didn't work${session?.error ? `: ${session.error}` : "."}`;
    case "expired":
      return "It took too long; start again.";
    case "cancelled":
      return "Cancelled.";
  }
}

function WeaverSessionDialog({ started, poll, done, onClose }: Active & { onClose: () => void }) {
  const [session, setSession] = useState<WeaverSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const doneRef = useRef(done);
  doneRef.current = done;
  const settled = !!session && SETTLED.has(session.status);

  const settledRef = useRef(false);
  settledRef.current = settled;

  useEffect(() => {
    let stopped = false;
    void (async () => {
      let failures = 0;
      while (!stopped) {
        const at = Date.now();
        try {
          // Each call waits on the server for a change (long polling).
          const next = await poll(started.sessionId);
          if (stopped) return;
          failures = 0;
          setSession(next);
          setError(null);
          if (SETTLED.has(next.status)) {
            if (next.status === "completed") await doneRef.current?.(next);
            return;
          }
          // An answer that came back at once (Weaver busy, a sign-in running) isn't a reason
          // to ask again at once.
          await sleep(Math.max(0, MIN_POLL_MS - (Date.now() - at)));
        } catch (e) {
          if (stopped) return;
          setError(errorMessage(e));
          await sleep(Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** failures++));
        }
      }
    })();
    return () => {
      stopped = true;
    };
  }, [poll, started.sessionId]);

  // Closing it (Esc, outside, ×) before it settles cancels the session, here and in Weaver.
  const close = () => {
    onClose();
    if (settledRef.current) return;
    void client.weaver
      .cancel({ sessionId: started.sessionId })
      .then(async (s) => {
        if (s.status === "completed") {
          await doneRef.current?.(s);
          toast.message(`It finished in Scrape Weaver first. ${statusLine(s)}`);
        } else if (s.status === "cancelled") {
          toast.message("Cancelled the Scrape Weaver request.");
        } else {
          toast.message(statusLine(s));
        }
      })
      .catch((e) => toast.error(`Couldn't cancel the Scrape Weaver request: ${errorMessage(e)}`));
  };

  const cancel = async () => {
    setCancelling(true);
    try {
      setSession(await client.weaver.cancel({ sessionId: started.sessionId }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setCancelling(false);
    }
  };

  const url = session?.url ?? started.url;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{settled ? "Scrape Weaver" : "Waiting for Scrape Weaver"}</DialogTitle>
          <DialogDescription>
            {settled
              ? "You can close the Scrape Weaver tab."
              : "Finish in the Scrape Weaver tab. It shows this code; check it matches:"}
          </DialogDescription>
        </DialogHeader>
        {!settled && (
          <p className="text-center font-mono text-2xl tracking-widest">{started.code}</p>
        )}
        <p className="flex items-center gap-2 text-sm">
          {!settled && <LoaderCircle className="size-4 shrink-0 animate-spin" />}
          <span>{statusLine(session)}</span>
        </p>
        {settled && !!session?.skipped.length && (
          <Alert>
            <AlertDescription>
              <span className="block">
                Not used here, and no longer shared with this workspace:
              </span>
              <ul className="list-disc pl-4">
                {session.skipped.map((s, i) => (
                  <li key={i}>
                    <span className="font-medium">{s.label}</span>: {s.reason}.
                  </li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        )}
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error} Trying again…</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          {!settled && (
            <>
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                className={buttonVariants({ variant: "outline" })}
              >
                <ExternalLink /> Open Scrape Weaver
              </a>
              <Button variant="ghost" disabled={cancelling} onClick={() => void cancel()}>
                Cancel
              </Button>
            </>
          )}
          {settled && <Button onClick={onClose}>Close</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
