import type { InboxItem, Route, TriageDecision } from "@scrapbook/contract";
import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Badge } from "@scrapbook/ui/components/badge";
import { Button } from "@scrapbook/ui/components/button";
import { Checkbox } from "@scrapbook/ui/components/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@scrapbook/ui/components/dropdown-menu";
import { Label } from "@scrapbook/ui/components/label";
import { cn } from "@scrapbook/ui/lib/utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowRightLeft,
  Bookmark,
  ChevronDown,
  Copy,
  EllipsisVertical,
  ExternalLink,
  RefreshCw,
  Sparkles,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";

import { agentName } from "@/lib/agents";
import { emailSource } from "@/lib/email";
import { errorMessage } from "@/lib/errors";
import {
  canDecide,
  formatAge,
  formatConfidence,
  isKeyboardShortcut,
  itemTitle,
  leafRoutes,
  orderCandidates,
  routePathLabel,
  sourceLabel,
  truncate,
} from "@/lib/inbox";
import { wantsSightings } from "@/lib/learning";
import { client, orpc } from "@/utils/orpc";

import { ConfirmDialog } from "./confirm-dialog";
import { AgentBadge, DecidedByBadge, EmailBadge, InboxStatusBadge } from "./inbox-badges";
import { RunStatusBadge } from "./integration-badges";
import { ProposalDetails, ProposalTriage } from "./proposal";
import { Sightings } from "./sightings";

/** Puts a changed item into every cached inbox query, then refreshes lists, counts and logs. */
function useItemUpdated() {
  const queryClient = useQueryClient();
  return async (item: InboxItem) => {
    queryClient.setQueryData(orpc.inbox.get.queryKey({ input: { id: item.id } }), item);
    queryClient.setQueriesData<{ items: InboxItem[] }>(
      { queryKey: orpc.inbox.list.key() },
      (old) => old && { ...old, items: old.items.map((i) => (i.id === item.id ? item : i)) },
    );
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.inbox.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.decisions.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.rules.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.runs.key() }),
    ]);
  };
}

/** Decide, reprocess, move and delete, with the caches kept in step. */
export function useInboxActions() {
  const queryClient = useQueryClient();
  const updated = useItemUpdated();
  const onError = (e: unknown) => toast.error(errorMessage(e));

  const decide = useMutation({
    mutationFn: (input: { id: string; decision: TriageDecision; remember?: "host" | null }) =>
      client.inbox.decide(input),
    onSuccess: async (item, input) => {
      if (input.remember) toast.success(`Added a rule for ${item.host ?? "this host"}`);
      if (item.status === "failed") {
        toast.error(
          item.error ?? (item.proposal ? "Accepting failed" : "Applying the route failed"),
        );
      }
      await updated(item);
    },
    onError,
  });
  const reprocess = useMutation({
    mutationFn: (id: string) => client.inbox.reprocess({ id }),
    onSuccess: updated,
    onError,
  });
  const move = useMutation({
    mutationFn: (input: { id: string; workspaceId: string; workspaceName: string }) =>
      client.inbox.move({ id: input.id, workspaceId: input.workspaceId }),
    onSuccess: async (_item, input) => {
      toast.success(`Moved to ${input.workspaceName}`);
      queryClient.removeQueries({ queryKey: orpc.inbox.get.queryKey({ input: { id: input.id } }) });
      await queryClient.invalidateQueries({ queryKey: orpc.inbox.key() });
    },
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => client.inbox.delete({ id }),
    onSuccess: async (_r, id) => {
      queryClient.setQueriesData<{ items: InboxItem[]; total: number }>(
        { queryKey: orpc.inbox.list.key() },
        (old) => old && { ...old, items: old.items.filter((i) => i.id !== id) },
      );
      queryClient.removeQueries({ queryKey: orpc.inbox.get.queryKey({ input: { id } }) });
      await queryClient.invalidateQueries({ queryKey: orpc.inbox.key() });
    },
    onError,
  });
  return { decide, reprocess, move, remove };
}

/**
 * One inbox item: what it is (title, URL, signals), notices (duplicate, other workspace), what
 * happened to it, and, while it waits, the one-tap triage buttons.
 */
export function InboxItemCard({
  item,
  routes,
  selected,
  onSelect,
  linkTitle = true,
  alwaysShowSightings = false,
  onDeleted,
}: {
  item: InboxItem;
  routes: Route[];
  /** Keyboard focus in the list: shows the 1–9 key hints. */
  selected?: boolean;
  onSelect?: () => void;
  /** Link the title to the item's page (off on that page itself). */
  linkTitle?: boolean;
  /** Show "Seen before" whatever the status (on the item's page); else only in triage or failed. */
  alwaysShowSightings?: boolean;
  onDeleted?: () => void;
}) {
  const actions = useInboxActions();
  const routeById = new Map(routes.map((r) => [r.id, r]));
  const applied = item.routeId ? routeById.get(item.routeId) : undefined;
  const title = itemTitle(item);
  const proposal = item.proposal;
  const agent = agentName(item.source);
  const email = emailSource(item.source);

  return (
    <article
      data-inbox-item={item.id}
      onClick={onSelect}
      className={cn(
        "bg-card grid gap-3 border p-4 text-sm",
        selected && "ring-ring/60 ring-2",
        item.status === "dismissed" && "opacity-70",
      )}
    >
      <header className="flex items-start gap-3">
        {item.signals.image && (
          <img
            src={item.signals.image}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            className="bg-muted size-14 shrink-0 object-cover"
          />
        )}
        <div className="grid min-w-0 flex-1 gap-0.5">
          <div className="flex min-w-0 items-center gap-2">
            {linkTitle ? (
              <Link
                to="/inbox/$itemId"
                params={{ itemId: item.id }}
                className="truncate font-medium hover:underline"
                title={title}
              >
                {title}
              </Link>
            ) : (
              <span className="truncate font-medium" title={title}>
                {title}
              </span>
            )}
            <InboxStatusBadge status={item.status} />
            {agent && <AgentBadge name={agent} />}
            {email && <EmailBadge email={email} />}
          </div>
          {item.url && (
            <a
              href={item.url}
              target="_blank"
              rel="noreferrer"
              className="text-muted-foreground flex min-w-0 items-center gap-1 text-xs hover:underline"
              title={item.normalizedUrl ?? item.url}
            >
              <ExternalLink className="size-3 shrink-0" />
              <span className="truncate">{item.url}</span>
            </a>
          )}
          <span className="text-muted-foreground text-xs">
            {[item.host, sourceLabel(item.source)].filter(Boolean).join(" · ")} ·{" "}
            <time dateTime={item.createdAt} title={new Date(item.createdAt).toLocaleString()}>
              {formatAge(item.createdAt)}
            </time>
          </span>
        </div>
        <ItemMenu item={item} actions={actions} onDeleted={onDeleted} />
      </header>

      {proposal ? (
        <>
          {item.text && (
            <blockquote
              className="text-muted-foreground border-l-2 pl-2 whitespace-pre-line"
              title="The agent's note"
            >
              {item.text}
            </blockquote>
          )}
          <ProposalDetails item={item} proposal={proposal} />
        </>
      ) : (
        <>
          {item.text && item.text !== item.url && (
            <p className="text-muted-foreground line-clamp-3 whitespace-pre-line">{item.text}</p>
          )}
          <SignalSummary item={item} />
        </>
      )}

      {item.duplicateOf && (
        <Notice icon={<Copy />}>
          Captured before,{" "}
          <Link
            to="/inbox/$itemId"
            params={{ itemId: item.duplicateOf.id }}
            className="underline underline-offset-2"
          >
            {formatAge(item.duplicateOf.createdAt)} ago
          </Link>{" "}
          ({item.duplicateOf.status}).
        </Notice>
      )}
      {item.otherWorkspace && !proposal && item.status !== "done" && (
        <Notice icon={<ArrowRightLeft />}>
          <span className="flex flex-wrap items-center gap-2">
            <span>
              Probably belongs in <strong>{item.otherWorkspace.name}</strong> (rule "
              {item.otherWorkspace.ruleName}").
            </span>
            <Button
              size="xs"
              variant="outline"
              disabled={actions.move.isPending}
              onClick={(e) => {
                e.stopPropagation();
                const ws = item.otherWorkspace!;
                actions.move.mutate(
                  { id: item.id, workspaceId: ws.id, workspaceName: ws.name },
                  { onSuccess: onDeleted },
                );
              }}
            >
              Move to {item.otherWorkspace.name}
            </Button>
          </span>
        </Notice>
      )}

      <Sightings itemId={item.id} enabled={wantsSightings(item.status, alwaysShowSightings)} />

      {item.status === "new" && (
        <p className="text-muted-foreground text-xs">Fetching signals and classifying…</p>
      )}
      {item.status === "failed" && item.error && (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertTitle>
            {proposal
              ? "Accepting the proposal failed"
              : `Applying ${applied ? routePathLabel(applied) : "the route"} failed`}
          </AlertTitle>
          <AlertDescription className="break-words whitespace-pre-line">
            {item.error}
            {item.runId && (
              <>
                {" "}
                <Link to="/runs/$runId" params={{ runId: item.runId }} className="underline">
                  View run
                </Link>
              </>
            )}
          </AlertDescription>
        </Alert>
      )}
      {item.status === "done" && <Outcome item={item} applied={applied} />}

      {canDecide(item.status) &&
        (proposal ? (
          <ProposalTriage item={item} proposal={proposal} selected={selected} actions={actions} />
        ) : (
          <Triage item={item} routes={routes} selected={selected} actions={actions} />
        ))}
    </article>
  );
}

function Notice({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="text-muted-foreground bg-muted/50 flex items-start gap-2 px-2 py-1.5 text-xs [&>svg]:mt-0.5 [&>svg]:size-3.5 [&>svg]:shrink-0">
      {icon}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** The signals that usually decide a route, in one line. */
function SignalSummary({ item }: { item: InboxItem }) {
  const s = item.signals;
  const errors = s.errors ?? [];
  const types = s.jsonLdTypes ?? [];
  const hasAny = s.siteName || s.ogType || types.length > 0 || s.caption || errors.length > 0;
  if (!hasAny) return null;
  return (
    <div className="grid gap-1">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {s.siteName && <span className="text-muted-foreground">{s.siteName}</span>}
        {s.ogType && (
          <Badge variant="outline" title="Open Graph og:type">
            og:{s.ogType}
          </Badge>
        )}
        {types.slice(0, 6).map((t) => (
          <Badge key={t} variant="secondary" title="JSON-LD @type">
            {t}
          </Badge>
        ))}
        {types.length > 6 && <span className="text-muted-foreground">+{types.length - 6}</span>}
        {errors.length > 0 && (
          <span
            className="text-muted-foreground flex items-center gap-1"
            title={errors.map((e) => `${e.source}: ${e.message}`).join("\n")}
          >
            <TriangleAlert className="size-3 text-amber-600" />
            {errors.length} signal {errors.length === 1 ? "error" : "errors"}
          </span>
        )}
      </div>
      {s.caption && s.caption !== item.title && (
        <p className="text-muted-foreground text-xs italic" title={s.caption}>
          “{truncate(s.caption, 200)}”
        </p>
      )}
    </div>
  );
}

/** What a done item turned into. */
function Outcome({ item, applied }: { item: InboxItem; applied: Route | undefined }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      {item.proposal ? (
        <strong>Accepted</strong>
      ) : (
        <span>
          <span className="text-muted-foreground">Routed to </span>
          <strong>
            {applied ? routePathLabel(applied) : item.routeId ? "(deleted route)" : "Just save"}
          </strong>
        </span>
      )}
      {item.recordId && (
        <Link
          to="/records/$recordId"
          params={{ recordId: item.recordId }}
          className="underline underline-offset-2"
        >
          Open record
        </Link>
      )}
      {item.runId && (
        <Link
          to="/runs/$runId"
          params={{ runId: item.runId }}
          className="flex items-center gap-1.5"
        >
          <span className="underline underline-offset-2">Run</span>
          {item.runStatus && <RunStatusBadge status={item.runStatus} />}
        </Link>
      )}
    </div>
  );
}

type Actions = ReturnType<typeof useInboxActions>;

function ItemMenu({
  item,
  actions,
  onDeleted,
}: {
  item: InboxItem;
  actions: Actions;
  onDeleted?: () => void;
}) {
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Item actions"
              onClick={(e) => e.stopPropagation()}
            />
          }
        >
          <EllipsisVertical />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuGroup>
            <DropdownMenuItem
              onClick={() => void navigate({ to: "/inbox/$itemId", params: { itemId: item.id } })}
            >
              Details and signals
            </DropdownMenuItem>
            {!item.proposal && (
              <DropdownMenuItem
                disabled={actions.reprocess.isPending}
                onClick={() => actions.reprocess.mutate(item.id)}
              >
                <RefreshCw /> Reprocess
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => setConfirm(true)}>
              <Trash2 /> Delete
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Delete this item?"
        confirmLabel="Delete"
        destructive
        pending={actions.remove.isPending}
        onConfirm={() => {
          setConfirm(false);
          actions.remove.mutate(item.id, {
            onSuccess: () => {
              toast.success("Deleted");
              onDeleted?.();
            },
          });
        }}
      >
        Records it created and runs it started stay. Its decisions stay in the log.
      </ConfirmDialog>
    </>
  );
}

/**
 * One-tap triage: a button per candidate route (the suggestion pre-selected), any other leaf
 * route, Just save and Dismiss.
 */
function Triage({
  item,
  routes,
  selected,
  actions,
}: {
  item: InboxItem;
  routes: Route[];
  selected?: boolean;
  actions: Actions;
}) {
  const [remember, setRemember] = useState(false);
  const candidates = orderCandidates(item.candidates, item.suggestion, routes);
  const candidateIds = new Set(candidates.map((r) => r.id));
  const others = leafRoutes(routes).filter((r) => !candidateIds.has(r.id));
  const suggestion = item.suggestion;
  const suggested = suggestion ? routes.find((r) => r.id === suggestion.routeId) : undefined;
  const pending = actions.decide.isPending;

  const decide = (decision: TriageDecision) =>
    actions.decide.mutate({
      id: item.id,
      decision,
      remember: decision.kind === "route" && remember && item.host ? "host" : null,
    });

  // Keys for the selected item: 1–9 picks a candidate, s saves, x dismisses.
  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isKeyboardShortcut(e) || actions.decide.isPending) return;
      const route = /^[1-9]$/.test(e.key) ? candidates[Number(e.key) - 1] : undefined;
      const decision: TriageDecision | null = route
        ? { kind: "route", routeId: route.id }
        : e.key === "s"
          ? { kind: "save" }
          : e.key === "x"
            ? { kind: "dismiss" }
            : null;
      if (!decision) return;
      e.preventDefault();
      decide(decision);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="grid gap-2 border-t pt-3" onClick={(e) => e.stopPropagation()}>
      {suggestion && suggested && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <Sparkles className="text-muted-foreground size-3.5" />
          <span className="text-muted-foreground">
            {suggestion.needsApproval ? "Chosen" : "Suggested"}:
          </span>
          <strong>{routePathLabel(suggested)}</strong>
          <DecidedByBadge by={suggestion.decidedBy} />
          <span className="tabular-nums">{formatConfidence(suggestion.confidence)}</span>
          {suggestion.needsApproval && <Badge variant="outline">destination needs approval</Badge>}
          {suggestion.reason && (
            <span className="text-muted-foreground basis-full">{suggestion.reason}</span>
          )}
        </div>
      )}

      {routes.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          No routes yet. <Link to="/routes">Add routes</Link> to send items somewhere with one tap.
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          {candidates.map((r, i) => {
            const isSuggested = r.id === suggestion?.routeId;
            return (
              <Button
                key={r.id}
                size="sm"
                variant={isSuggested ? "default" : "outline"}
                disabled={pending}
                title={r.description ?? undefined}
                onClick={() => decide({ kind: "route", routeId: r.id })}
              >
                {selected && i < 9 && <kbd className="text-[10px] opacity-60">{i + 1}</kbd>}
                {isSuggested && suggestion?.needsApproval ? "Approve: " : ""}
                {routePathLabel(r)}
              </Button>
            );
          })}
          {others.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="sm" variant="ghost" disabled={pending} />}>
                Other route… <ChevronDown />
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-56">
                <DropdownMenuGroup>
                  <DropdownMenuLabel>
                    {candidates.length > 0 ? "Not among the candidates" : "Routes"}
                  </DropdownMenuLabel>
                  {others.map((r) => (
                    <DropdownMenuItem
                      key={r.id}
                      onClick={() => decide({ kind: "route", routeId: r.id })}
                    >
                      {routePathLabel(r)}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant="secondary"
          disabled={pending}
          onClick={() => decide({ kind: "save" })}
        >
          <Bookmark /> Just save
          {selected && <kbd className="text-[10px] opacity-60">s</kbd>}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={() => decide({ kind: "dismiss" })}
        >
          <X /> Dismiss
          {selected && <kbd className="text-[10px] opacity-60">x</kbd>}
        </Button>
        {item.host && routes.length > 0 && (
          <Label className="text-muted-foreground ml-auto flex items-center gap-2 text-xs font-normal">
            <Checkbox checked={remember} onCheckedChange={(v) => setRemember(v === true)} />
            Remember for {item.host}
          </Label>
        )}
      </div>
    </div>
  );
}
