import type { EnrichCandidate, Enricher, RecordItem, TypeDef } from "@scrapbook/contract";
import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import { Checkbox } from "@scrapbook/ui/components/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@scrapbook/ui/components/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@scrapbook/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@scrapbook/ui/components/dropdown-menu";
import { Input } from "@scrapbook/ui/components/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { cn } from "@scrapbook/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronRight, ExternalLink, RefreshCw, Search, Wand2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { canRefresh, defaultSelection, formatValue, isImageSrc } from "@/lib/enrichers";
import { errorMessage } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

import { JsonBlock } from "./json-block";

/** Refreshes what an apply or refresh may have changed on the record. */
function useInvalidateRecord(recordId: string) {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: orpc.records.get.queryKey({ input: { id: recordId } }),
      }),
      queryClient.invalidateQueries({ queryKey: orpc.records.list.key() }),
    ]);
}

function changedLabel(changed: string[]): string {
  return changed.length === 0
    ? "Nothing changed"
    : `Updated ${changed.length} field${changed.length === 1 ? "" : "s"}: ${changed.join(", ")}`;
}

/**
 * The reviewed enrichment of one record: search (editable query), pick a candidate, review
 * each change (field / current / proposed, ticked by default for empty fields), apply.
 */
export function EnrichFlow({
  enricher,
  recordId,
  onApplied,
}: {
  enricher: Pick<Enricher, "id" | "kind" | "name">;
  recordId: string;
  onApplied?: () => void;
}) {
  const invalidate = useInvalidateRecord(recordId);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<EnrichCandidate | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const preview = useMutation({
    mutationFn: (candidate: EnrichCandidate) =>
      client.enrichers.preview({ id: enricher.id, recordId, candidate }),
    onSuccess: (r) => setSelected(defaultSelection(r.changes)),
  });

  const pick = (c: EnrichCandidate) => {
    setPicked(c);
    preview.mutate(c);
  };

  const search = useMutation({
    mutationFn: (q: string | null) =>
      client.enrichers.search({ id: enricher.id, recordId, query: q }),
    onMutate: () => setPicked(null),
    onSuccess: (r) => {
      if (r.query !== null) setQuery(r.query);
      // ScrapeLoom has one result (the page itself): go straight to its review.
      if (enricher.kind === "scrapeloom" && r.candidates.length === 1) pick(r.candidates[0]!);
    },
  });

  const apply = useMutation({
    mutationFn: () =>
      client.enrichers.apply({
        id: enricher.id,
        recordId,
        candidate: picked!,
        fields: [...selected],
      }),
    onSuccess: async (r) => {
      toast.success(changedLabel(r.changed));
      await invalidate();
      onApplied?.();
    },
  });

  // Search with the enricher's own query when opened (or when the record changes).
  const runSearch = search.mutate;
  useEffect(() => {
    runSearch(null);
  }, [recordId, enricher.id, runSearch]);

  const candidates = search.data?.candidates;

  return (
    <div className="grid min-w-0 gap-3">
      {enricher.kind === "http" ? (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim()) search.mutate(query.trim());
          }}
        >
          <Input
            aria-label="Search for"
            placeholder="Search for…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Button type="submit" variant="outline" disabled={!query.trim() || search.isPending}>
            <Search /> Search
          </Button>
        </form>
      ) : (
        search.data?.query && (
          <p className="text-muted-foreground truncate text-xs">
            Reading <code>{search.data.query}</code>
          </p>
        )
      )}

      {search.isPending && <p className="text-muted-foreground text-sm">Searching…</p>}
      {search.error && (
        <Alert variant="destructive">
          <AlertTitle>
            {enricher.kind === "http" ? "Search failed" : "Couldn't read the page"}
          </AlertTitle>
          <AlertDescription className="break-words">{errorMessage(search.error)}</AlertDescription>
        </Alert>
      )}

      {candidates && !picked && (
        <>
          {candidates.length === 0 ? (
            <p className="text-muted-foreground text-sm">No matches. Try another query.</p>
          ) : (
            <ul className="divide-border grid max-h-80 divide-y overflow-y-auto border">
              {candidates.map((c) => (
                <CandidateRow key={c.id} candidate={c} onPick={() => pick(c)} />
              ))}
            </ul>
          )}
        </>
      )}

      {picked && (
        <div className="grid gap-3">
          <div className="flex items-center gap-2">
            <ul className="min-w-0 flex-1 border">
              <CandidateRow candidate={picked} />
            </ul>
            {enricher.kind === "http" && candidates && candidates.length > 1 && (
              <Button type="button" size="sm" variant="ghost" onClick={() => setPicked(null)}>
                Pick another
              </Button>
            )}
          </div>
          {preview.isPending && <p className="text-muted-foreground text-sm">Looking it up…</p>}
          {preview.error && (
            <Alert variant="destructive">
              <AlertTitle>Lookup failed</AlertTitle>
              <AlertDescription className="break-words">
                {errorMessage(preview.error)}
              </AlertDescription>
            </Alert>
          )}
          {preview.data && (
            <>
              {preview.data.errors.length > 0 && (
                <Alert variant="destructive">
                  <AlertTitle>Mapping problems</AlertTitle>
                  <AlertDescription>
                    {preview.data.errors.map((e, i) => (
                      <p key={i}>{e}</p>
                    ))}
                  </AlertDescription>
                </Alert>
              )}
              {preview.data.changes.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  Nothing to change: the record already has these values.
                </p>
              ) : (
                <ChangesTable
                  changes={preview.data.changes}
                  selected={selected}
                  onChange={setSelected}
                />
              )}
              <Collapsible>
                <CollapsibleTrigger className="group text-muted-foreground flex items-center gap-1 text-xs">
                  <ChevronRight className="size-3.5 transition-transform group-data-[panel-open]:rotate-90" />
                  Payload (what the mapping sees as <code>payload</code>)
                </CollapsibleTrigger>
                <CollapsibleContent className="pt-1">
                  <JsonBlock value={preview.data.payload} className="max-h-72" />
                </CollapsibleContent>
              </Collapsible>
              {apply.error && (
                <Alert variant="destructive">
                  <AlertTitle>Not applied</AlertTitle>
                  <AlertDescription className="break-words">
                    {errorMessage(apply.error)}
                  </AlertDescription>
                </Alert>
              )}
              <div className="flex justify-end">
                <Button
                  type="button"
                  disabled={selected.size === 0 || apply.isPending}
                  onClick={() => apply.mutate()}
                >
                  Apply {selected.size} change{selected.size === 1 ? "" : "s"}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function CandidateRow({ candidate, onPick }: { candidate: EnrichCandidate; onPick?: () => void }) {
  const body = (
    <>
      {isImageSrc(candidate.image) ? (
        <img
          src={candidate.image}
          alt=""
          loading="lazy"
          className="bg-muted size-12 shrink-0 object-cover"
        />
      ) : (
        <span className="bg-muted size-12 shrink-0" />
      )}
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="truncate text-sm font-medium">{candidate.title ?? candidate.id}</span>
        {candidate.subtitle && (
          <span className="text-muted-foreground truncate text-xs">{candidate.subtitle}</span>
        )}
      </span>
    </>
  );
  return (
    <li className="flex items-center gap-2 pr-2">
      {onPick ? (
        <button
          type="button"
          className="hover:bg-muted/50 flex min-w-0 flex-1 items-center gap-3 p-2 text-left"
          onClick={onPick}
        >
          {body}
        </button>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-3 p-2">{body}</span>
      )}
      {candidate.url && (
        <a
          href={candidate.url}
          target="_blank"
          rel="noreferrer"
          className="text-muted-foreground hover:text-foreground shrink-0"
          aria-label="Open the source"
        >
          <ExternalLink className="size-4" />
        </a>
      )}
    </li>
  );
}

type Change = { field: string; name: string; from: unknown; to: unknown; apply: boolean };

function ChangesTable({
  changes,
  selected,
  onChange,
}: {
  changes: Change[];
  selected: Set<string>;
  onChange: (s: Set<string>) => void;
}) {
  const toggle = (field: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(field);
    else next.delete(field);
    onChange(next);
  };
  return (
    <div className="max-h-80 overflow-auto border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-8" />
            <TableHead>Field</TableHead>
            <TableHead>Current</TableHead>
            <TableHead>Proposed</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {changes.map((c) => {
            const on = selected.has(c.field);
            return (
              <TableRow key={c.field} className="align-top">
                <TableCell>
                  <Checkbox
                    aria-label={`Apply ${c.name}`}
                    checked={on}
                    onCheckedChange={(v) => toggle(c.field, v)}
                  />
                </TableCell>
                <TableCell className="font-medium">{c.name}</TableCell>
                <TableCell
                  className={cn(
                    "text-muted-foreground max-w-48 text-xs break-words whitespace-normal",
                    on && c.from !== null && "line-through",
                  )}
                >
                  {formatValue(c.from)}
                </TableCell>
                <TableCell className="max-w-64 text-xs break-words whitespace-normal">
                  {formatValue(c.to)}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * "Enrich" on a record page: one item per enricher of the record's type (opens the reviewed
 * flow), plus "Refresh from …" for those that can look the record up again without a search.
 * `openId`/`onOpenIdChange` let the page open one enricher's flow (e.g. from the capture note).
 */
export function EnrichMenu({
  record,
  type,
  openId: controlledId,
  onOpenIdChange,
}: {
  record: RecordItem;
  type: TypeDef;
  openId?: string | null;
  onOpenIdChange?: (id: string | null) => void;
}) {
  const enrichers = useQuery(orpc.enrichers.list.queryOptions({ input: { typeId: type.id } }));
  const invalidate = useInvalidateRecord(record.id);
  const [ownId, setOwnId] = useState<string | null>(null);
  const openId = controlledId === undefined ? ownId : controlledId;
  const open = enrichers.data?.find((e) => e.id === openId) ?? null;
  const setOpen = (e: Enricher | null) => {
    setOwnId(e?.id ?? null);
    onOpenIdChange?.(e?.id ?? null);
  };
  const [refreshError, setRefreshError] = useState<{ enricher: Enricher; message: string } | null>(
    null,
  );

  const refresh = useMutation({
    mutationFn: (e: Enricher) => client.enrichers.refresh({ id: e.id, recordId: record.id }),
    onMutate: () => setRefreshError(null),
    onSuccess: async (r) => {
      toast.success(changedLabel(r.changed));
      await invalidate();
    },
    onError: (err, e) => setRefreshError({ enricher: e, message: errorMessage(err) }),
  });

  const list = enrichers.data ?? [];
  if (list.length === 0) return null;
  const refreshable = list.filter((e) => canRefresh(e, record.data, type.fields));

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline" disabled={refresh.isPending} />}>
          <Wand2 /> Enrich
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Search and review</DropdownMenuLabel>
            {list.map((e) => (
              <DropdownMenuItem key={e.id} onClick={() => setOpen(e)}>
                {e.name}…
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
          {refreshable.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                {refreshable.map((e) => (
                  <DropdownMenuItem key={e.id} onClick={() => refresh.mutate(e)}>
                    <RefreshCw /> Refresh from {e.name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem render={<Link to="/enrichers" />}>Manage enrichers</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={!!open} onOpenChange={(o) => !o && setOpen(null)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Enrich with {open?.name}</DialogTitle>
            <DialogDescription>
              Pick a match and choose which changes to apply. Only empty fields are ticked unless
              the enricher overwrites.
            </DialogDescription>
          </DialogHeader>
          {open && (
            <EnrichFlow enricher={open} recordId={record.id} onApplied={() => setOpen(null)} />
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!refreshError} onOpenChange={(o) => !o && setRefreshError(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Couldn't refresh from {refreshError?.enricher.name}</DialogTitle>
          </DialogHeader>
          <Alert variant="destructive">
            <AlertDescription className="break-words">{refreshError?.message}</AlertDescription>
          </Alert>
          <div className="flex justify-end">
            <Button
              variant="outline"
              onClick={() => {
                const e = refreshError?.enricher ?? null;
                setRefreshError(null);
                setOpen(e);
              }}
            >
              <Search /> Search instead
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
