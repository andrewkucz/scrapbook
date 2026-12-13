import type { InboxItem } from "@scrapbook/contract";
import { Button } from "@scrapbook/ui/components/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@scrapbook/ui/components/empty";
import { Input } from "@scrapbook/ui/components/input";
import { Textarea } from "@scrapbook/ui/components/textarea";
import { cn } from "@scrapbook/ui/lib/utils";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Inbox, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { InboxItemCard } from "@/components/inbox-item-card";
import { Pager } from "@/components/pager";
import { RuleSuggestionsBanner } from "@/components/rule-suggestions";
import { errorMessage } from "@/lib/errors";
import {
  INBOX_PAGE_SIZE,
  INBOX_TABS,
  type InboxSearch,
  captureInput,
  inboxListInput,
  isKeyboardShortcut,
  isTypingTarget,
  parseInboxSearch,
  pollWhileNew,
  tabCount,
  tabIncludes,
} from "@/lib/inbox";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/inbox/")({
  validateSearch: parseInboxSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ context, deps }) =>
    Promise.all([
      context.queryClient.ensureQueryData(
        orpc.inbox.list.queryOptions({ input: inboxListInput(deps) }),
      ),
      context.queryClient.ensureQueryData(orpc.routes.list.queryOptions()),
    ]),
  component: InboxPage,
});

type ListData = { items: InboxItem[]; total: number; counts: Partial<Record<string, number>> };

/** Captures into the inbox and shows the new item at once on the current page. */
function useCapture(search: InboxSearch) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { url: string } | { text: string }) =>
      client.inbox.capture({ ...input, source: { kind: "web" } }),
    onSuccess: async (item) => {
      const tab = search.status ?? "open";
      if (!search.page && !search.q && tabIncludes(tab, item.status)) {
        queryClient.setQueryData<ListData>(
          orpc.inbox.list.queryKey({ input: inboxListInput(search) }),
          (old) =>
            old && {
              items: [item, ...old.items.filter((i) => i.id !== item.id)],
              total: old.total + 1,
              counts: { ...old.counts, [item.status]: (old.counts[item.status] ?? 0) + 1 },
            },
        );
      } else {
        toast.success("Captured", { description: item.url ?? item.text ?? undefined });
      }
      await queryClient.invalidateQueries({ queryKey: orpc.inbox.key() });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

function InboxPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { me } = Route.useRouteContext();
  const tab = search.status ?? "open";
  const page = search.page ?? 0;

  const list = useQuery({
    ...orpc.inbox.list.queryOptions({ input: inboxListInput(search) }),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => pollWhileNew(q.state.data?.items),
  });
  const routes = useQuery(orpc.routes.list.queryOptions());
  const items = list.data?.items ?? [];
  const capture = useCapture(search);

  // Paste anywhere on the page (outside a field) captures.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (isTypingTarget(e.target)) return;
      const input = captureInput(e.clipboardData?.getData("text") ?? "");
      if (!input) return;
      e.preventDefault();
      capture.mutate(input);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [capture]);

  const selection = useKeyboardSelection(items);

  const workspace = me.workspaces.find((w) => w.id === me.currentWorkspaceId);
  const aiOff = !me.ai.configured || workspace?.settings.aiEnabled === false;

  return (
    <div className="mx-auto grid w-full max-w-4xl content-start gap-4 p-4">
      <div className="flex items-center gap-3">
        <h1 className="text-2xl font-semibold">Inbox</h1>
        <span className="text-muted-foreground text-sm">
          {tabCount(list.data?.counts, "open")} open
        </span>
      </div>

      <CaptureBox onCapture={(input) => capture.mutate(input)} pending={capture.isPending} />
      <RuleSuggestionsBanner />

      <div className="flex flex-wrap items-center gap-x-1 gap-y-2 border-b">
        {INBOX_TABS.map((t) => {
          const count = tabCount(list.data?.counts, t.value);
          return (
            <Link
              key={t.value}
              to="/inbox"
              search={{ status: t.value === "open" ? undefined : t.value, q: search.q }}
              className={cn(
                "text-muted-foreground -mb-px flex items-center gap-1.5 border-b-2 border-transparent px-2.5 py-1.5 text-sm",
                tab === t.value && "border-foreground text-foreground",
              )}
            >
              {t.label}
              {count > 0 && (
                <span
                  className={cn(
                    "bg-muted px-1 text-xs tabular-nums",
                    t.value === "failed" && "text-destructive",
                  )}
                >
                  {count}
                </span>
              )}
            </Link>
          );
        })}
        <SearchBox
          value={search.q ?? ""}
          onChange={(q) =>
            void navigate({ search: (s) => ({ ...s, q: q || undefined, page: undefined }) })
          }
        />
      </div>

      {aiOff && tab === "open" && (
        <p className="text-muted-foreground text-xs">
          {me.ai.configured ? (
            <>
              AI is off for this workspace (
              <Link to="/settings/workspace" className="underline">
                settings
              </Link>
              ):
            </>
          ) : (
            "The classifier's LLM step isn't configured on this server:"
          )}{" "}
          items no <Link to="/rules">rule</Link> decides wait here in triage.
        </p>
      )}

      {items.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <Inbox className="text-muted-foreground size-6" />
            <EmptyTitle>
              {search.q ? "Nothing matches" : tab === "open" ? "Inbox zero" : "Nothing here"}
            </EmptyTitle>
            <EmptyDescription>
              {tab === "open" && !search.q
                ? "Paste a URL anywhere on this page, share one from your phone, or POST it to the API."
                : "Try another tab."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="grid gap-3">
          {items.map((item) => (
            <InboxItemCard
              key={item.id}
              item={item}
              routes={routes.data ?? []}
              selected={selection.selectedId === item.id}
              onSelect={() => selection.select(item.id)}
            />
          ))}
        </div>
      )}

      {(list.data?.total ?? 0) > INBOX_PAGE_SIZE && (
        <Pager
          page={page}
          pageSize={INBOX_PAGE_SIZE}
          total={list.data?.total ?? 0}
          onPage={(p) => void navigate({ search: (s) => ({ ...s, page: p || undefined }) })}
        />
      )}
      {items.length > 0 && (
        <p className="text-muted-foreground text-xs">
          Keys: <kbd>j</kbd>/<kbd>k</kbd> select, <kbd>1</kbd>–<kbd>9</kbd> route, <kbd>s</kbd> just
          save, <kbd>x</kbd> dismiss.
        </p>
      )}
    </div>
  );
}

function CaptureBox({
  onCapture,
  pending,
}: {
  onCapture: (input: { url: string } | { text: string }) => void;
  pending: boolean;
}) {
  const [value, setValue] = useState("");
  const input = captureInput(value);
  const submit = () => {
    if (!input) return;
    onCapture(input);
    setValue("");
  };
  return (
    <form
      className="flex items-start gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Textarea
        aria-label="Capture a URL or text"
        rows={1}
        className="max-h-40 min-h-8 text-sm md:text-sm"
        placeholder="Paste or type a URL or text, then Enter"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <Button type="submit" disabled={!input || pending}>
        Capture
      </Button>
    </form>
  );
}

function SearchBox({ value, onChange }: { value: string; onChange: (q: string) => void }) {
  const [text, setText] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <div className="relative mb-1 ml-auto w-full sm:w-56">
      <Search className="text-muted-foreground pointer-events-none absolute top-2 left-2 size-3.5" />
      <Input
        aria-label="Search the inbox"
        placeholder="Search"
        className="pl-7"
        value={text}
        onChange={(e) => {
          const next = e.target.value;
          setText(next);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => onChange(next.trim()), 300);
        }}
      />
    </div>
  );
}

/** j/k move a selection through the list; when the selected item leaves, the next one takes over. */
function useKeyboardSelection(items: InboxItem[]) {
  const [selected, setSelected] = useState<{ id: string; index: number } | null>(null);
  const ids = items.map((i) => i.id);
  const index = selected ? ids.indexOf(selected.id) : -1;
  // The selected item left the list (decided on the Open tab): select whatever took its place.
  const selectedId =
    selected && index === -1
      ? (ids[Math.min(selected.index, ids.length - 1)] ?? null)
      : (selected?.id ?? null);

  const select = (id: string) => setSelected({ id, index: ids.indexOf(id) });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isKeyboardShortcut(e) || (e.key !== "j" && e.key !== "k") || ids.length === 0) return;
      e.preventDefault();
      const current = selectedId ? ids.indexOf(selectedId) : -1;
      const next =
        current === -1
          ? 0
          : Math.max(0, Math.min(ids.length - 1, current + (e.key === "j" ? 1 : -1)));
      setSelected({ id: ids[next]!, index: next });
      document
        .querySelector(`[data-inbox-item="${ids[next]}"]`)
        ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return { selectedId, select };
}
