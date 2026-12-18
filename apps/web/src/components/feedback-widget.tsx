/**
 * The floating feedback button (ADR 0031): write a note about the current page, optionally pick
 * the element it's about, and file it as a GitHub issue for an agent to pick up later.
 */
import type { FeedbackContext, FeedbackElement } from "@scrapbook/contract";
import { Button } from "@scrapbook/ui/components/button";
import { Textarea } from "@scrapbook/ui/components/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@scrapbook/ui/components/tooltip";
import { cn } from "@scrapbook/ui/lib/utils";
import { useMutation } from "@tanstack/react-query";
import { useLocation, useMatches } from "@tanstack/react-router";
import { Crosshair, MessageSquarePlus, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { describeElement, elementLabel } from "@/lib/feedback-context";
import { orpc } from "@/utils/orpc";

/** Marks the widget's own DOM so the picker ignores it. */
const WIDGET_ATTR = "data-feedback-widget";
const DRAFT_KEY = "sb_feedback_draft";

const isMac = () => typeof navigator !== "undefined" && /Mac|iP(hone|ad)/.test(navigator.platform);

export function FeedbackWidget() {
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [message, setMessage] = useState("");
  const [element, setElement] = useState<FeedbackElement | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const matches = useMatches();
  const location = useLocation();

  // Keep an unsent note across reloads and closes.
  useEffect(() => setMessage(localStorage.getItem(DRAFT_KEY) ?? ""), []);
  useEffect(() => {
    if (message) localStorage.setItem(DRAFT_KEY, message);
    else localStorage.removeItem(DRAFT_KEY);
  }, [message]);

  // ⌘⇧. / Ctrl+Shift+. toggles the panel.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.code === "Period") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (open) textarea.current?.focus();
  }, [open]);

  const leaf = matches.at(-1);
  const context: FeedbackContext = {
    routeIds: matches.map((m) => m.routeId).filter((id) => id !== "__root__"),
    pathname: location.pathname,
    search: location.searchStr || undefined,
    params:
      leaf && Object.keys(leaf.params).length ? (leaf.params as Record<string, string>) : undefined,
    viewport:
      typeof window === "undefined"
        ? undefined
        : { width: window.innerWidth, height: window.innerHeight },
    userAgent: typeof navigator === "undefined" ? undefined : navigator.userAgent,
    element: element ?? undefined,
  };

  const file = useMutation({
    ...orpc.feedback.create.mutationOptions(),
    onSuccess: ({ number, url }) => {
      setMessage("");
      setElement(null);
      setOpen(false);
      toast.success(`Filed feedback #${number}`, {
        action: { label: "Open", onClick: () => window.open(url, "_blank", "noopener") },
      });
    },
    // The note stays in the box (and the draft) so nothing is lost.
    onError: (e) => toast.error(errorMessage(e)),
  });

  const submit = () => {
    if (!message.trim() || file.isPending) return;
    file.mutate({ message, context });
  };

  const picked = useCallback((el: FeedbackElement | null) => {
    setPicking(false);
    if (el) setElement(el);
    setOpen(true);
  }, []);

  return (
    <>
      {picking && <ElementPicker onDone={picked} />}
      <div
        {...{ [WIDGET_ATTR]: "" }}
        className={cn(
          "fixed right-4 bottom-4 z-50 flex flex-col items-end gap-2",
          picking && "hidden",
        )}
      >
        {open && (
          <div
            role="dialog"
            aria-label="Feedback"
            className="bg-popover text-popover-foreground ring-foreground/10 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-3 p-3 text-xs shadow-lg ring-1"
            onKeyDown={(e) => {
              if (e.key === "Escape") setOpen(false);
            }}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-medium">Feedback</p>
                <p className="text-muted-foreground">
                  Filed as a public GitHub issue with this page's route.
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Close feedback"
                onClick={() => setOpen(false)}
              >
                <X />
              </Button>
            </div>
            <Textarea
              ref={textarea}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  submit();
                }
              }}
              placeholder="What should change here?"
              className="max-h-64 min-h-24"
              aria-label="Feedback message"
            />
            {element ? (
              <div className="bg-muted flex items-center gap-2 px-2 py-1">
                <Crosshair className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate font-mono" title={element.selector}>
                  {elementLabel(element)}
                </span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Remove picked element"
                  onClick={() => setElement(null)}
                >
                  <X />
                </Button>
              </div>
            ) : (
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => {
                  setOpen(false);
                  setPicking(true);
                }}
              >
                <Crosshair />
                Pick element
              </Button>
            )}
            <details className="text-muted-foreground">
              <summary className="cursor-pointer select-none">What gets sent</summary>
              <pre className="bg-muted mt-2 max-h-48 overflow-auto p-2 text-[10px] leading-snug whitespace-pre-wrap">
                {JSON.stringify(context, null, 2)}
              </pre>
            </details>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">{isMac() ? "⌘" : "Ctrl"}+Enter to send</span>
              <Button size="sm" onClick={submit} disabled={!message.trim() || file.isPending}>
                {file.isPending ? "Filing…" : "File issue"}
              </Button>
            </div>
          </div>
        )}
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon"
                variant={open ? "secondary" : "default"}
                className={cn(
                  "rounded-full shadow-lg",
                  // React Query's devtools button sits in this corner in development.
                  import.meta.env.DEV && "mr-12",
                )}
                aria-label="Feedback"
                aria-expanded={open}
                onClick={() => setOpen((o) => !o)}
              />
            }
          >
            <MessageSquarePlus />
          </TooltipTrigger>
          <TooltipContent side="left">Feedback ({isMac() ? "⌘⇧." : "Ctrl+Shift+."})</TooltipContent>
        </Tooltip>
      </div>
    </>
  );
}

/**
 * Highlights the element under the pointer; a click picks it, Escape cancels. Clicks are
 * swallowed while picking so the page doesn't react to them.
 */
function ElementPicker({ onDone }: { onDone: (el: FeedbackElement | null) => void }) {
  const [box, setBox] = useState<DOMRect | null>(null);
  const [label, setLabel] = useState("");
  const target = useRef<Element | null>(null);

  useEffect(() => {
    const at = (e: MouseEvent) => {
      const el = document.elementFromPoint(e.clientX, e.clientY);
      return el && !el.closest(`[${WIDGET_ATTR}]`) ? el : null;
    };
    const move = (e: MouseEvent) => {
      const el = at(e);
      target.current = el;
      setBox(el ? el.getBoundingClientRect() : null);
      setLabel(
        el
          ? el.tagName.toLowerCase() +
              (el.getAttribute("data-slot") ? `[${el.getAttribute("data-slot")}]` : "")
          : "",
      );
    };
    const swallow = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const click = (e: MouseEvent) => {
      swallow(e);
      const el = at(e) ?? target.current;
      onDone(el ? describeElement(el) : null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        swallow(e);
        onDone(null);
      }
    };
    const blocked = ["pointerdown", "mousedown", "pointerup", "mouseup"] as const;
    // The overlay lets the pointer through, so the crosshair has to win over the page's cursors.
    const cursor = document.createElement("style");
    cursor.textContent = "* { cursor: crosshair !important; }";
    document.head.append(cursor);
    window.addEventListener("mousemove", move, true);
    window.addEventListener("click", click, true);
    window.addEventListener("keydown", key, true);
    for (const t of blocked) window.addEventListener(t, swallow, true);
    return () => {
      window.removeEventListener("mousemove", move, true);
      window.removeEventListener("click", click, true);
      window.removeEventListener("keydown", key, true);
      for (const t of blocked) window.removeEventListener(t, swallow, true);
      cursor.remove();
    };
  }, [onDone]);

  return (
    <div {...{ [WIDGET_ATTR]: "" }} className="pointer-events-none fixed inset-0 z-[60]">
      <div className="bg-foreground text-background fixed top-3 left-1/2 -translate-x-1/2 px-3 py-1.5 text-xs shadow-lg">
        Click the element this is about · Esc to cancel
      </div>
      {box && (
        <div
          className="border-primary bg-primary/10 fixed border-2"
          style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
        >
          <span className="bg-primary text-primary-foreground absolute -top-5 left-0 px-1 font-mono text-[10px] whitespace-nowrap">
            {label}
          </span>
        </div>
      )}
    </div>
  );
}
