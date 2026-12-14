import { TILE_KINDS, type Tile, type TileKind, type TypeDef } from "@scrapbook/contract";
import { Alert, AlertDescription } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import { Card } from "@scrapbook/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@scrapbook/ui/components/dialog";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";
import { Textarea } from "@scrapbook/ui/components/textarea";
import { cn } from "@scrapbook/ui/lib/utils";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { uiFor } from "@/fields/registry";
import {
  DEFAULT_INBOX_DAYS,
  DEFAULT_RECORDS_LIMIT,
  SYSTEM_TILE_SORTS,
  TILE_KIND_INFO,
  type TileDraft,
  dataPath,
  defaultTileName,
  draftFromTile,
  draftProblem,
  firstDateField,
  tileFromDraft,
} from "@/lib/dashboard";
import { errorMessage } from "@/lib/errors";
import { useDebounced } from "@/lib/use-debounced";
import { client, orpc } from "@/utils/orpc";

import { TileBody } from "./dashboard-tile";

/** Add (no `tile`) or edit a dashboard tile, with a live preview. */
export function TileEditorDialog({
  tile,
  open,
  onOpenChange,
  timeZone,
}: {
  tile?: Tile;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  timeZone: string | undefined;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{tile ? `Edit ${tile.name}` : "Add a tile"}</DialogTitle>
          <DialogDescription>
            A tile is a query over one type plus an optional line template, worked out each time the
            dashboard loads.
          </DialogDescription>
        </DialogHeader>
        {open && (
          <TileForm
            key={tile?.id ?? "new"}
            tile={tile}
            timeZone={timeZone}
            onSaved={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function TileForm({
  tile,
  timeZone,
  onSaved,
}: {
  tile?: Tile;
  timeZone: string | undefined;
  onSaved: () => void;
}) {
  const queryClient = useQueryClient();
  const types = useQuery(orpc.types.list.queryOptions());
  const [draft, setDraft] = useState<TileDraft>(() => draftFromTile(tile));
  const [nameTouched, setNameTouched] = useState(!!tile);
  const set = (patch: Partial<TileDraft>) => setDraft((d) => ({ ...d, ...patch }));

  const type = types.data?.find((t) => t.id === draft.typeId);
  const name = nameTouched ? draft.name : defaultTileName(draft.kind, type?.name);
  const input = tileFromDraft({ ...draft, name: name.trim() || defaultTileName(draft.kind) });
  const problem = draftProblem(draft);

  // Debounce the serialized tile: a fresh object every render would never settle.
  const debounced = JSON.parse(useDebounced(JSON.stringify(input), 400)) as typeof input;
  const preview = useQuery({
    ...orpc.dashboard.preview.queryOptions({ input: { ...debounced, timeZone } }),
    enabled: debounced.kind === "inbox" || !!debounced.config.typeId,
    retry: false,
    placeholderData: keepPreviousData,
    meta: { inlineError: true },
  });

  const save = useMutation({
    mutationFn: () =>
      tile ? client.dashboard.update({ id: tile.id, ...input }) : client.dashboard.create(input),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: orpc.dashboard.key() });
      onSaved();
    },
  });

  const pickType = (typeId: string) => {
    const next = types.data?.find((t) => t.id === typeId);
    // A sort on another type's field wouldn't exist on this one.
    const keepSort =
      draft.sortField.startsWith("_") || next?.fields.some((f) => f.key === draft.sortField);
    set({ typeId, sortField: keepSort ? draft.sortField : "" });
  };

  return (
    <form
      className="grid gap-4 md:grid-cols-[1fr_18rem]"
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem) save.mutate();
      }}
    >
      <div className="grid content-start gap-4">
        {save.error && (
          <Alert variant="destructive">
            <AlertDescription>{errorMessage(save.error)}</AlertDescription>
          </Alert>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1">
            <Label htmlFor="tile-name">Name</Label>
            <Input
              id="tile-name"
              value={name}
              maxLength={100}
              onChange={(e) => {
                setNameTouched(true);
                set({ name: e.target.value });
              }}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="tile-type">Type</Label>
            <NativeSelect
              id="tile-type"
              className="w-full"
              value={draft.typeId}
              disabled={draft.kind === "inbox"}
              aria-invalid={(draft.kind !== "inbox" && !draft.typeId) || undefined}
              onChange={(e) => pickType(e.target.value)}
            >
              <NativeSelectOption value="">
                {draft.kind === "inbox" ? "Not needed" : "Pick a type…"}
              </NativeSelectOption>
              {types.data?.map((t) => (
                <NativeSelectOption key={t.id} value={t.id}>
                  {t.icon ? `${t.icon} ` : ""}
                  {t.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        </div>

        <fieldset className="grid gap-1">
          <legend className="mb-1 text-sm font-medium">Kind</legend>
          <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Kind">
            {TILE_KINDS.map((k: TileKind) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={k === draft.kind}
                onClick={() => set({ kind: k })}
                className={cn(
                  "grid gap-0.5 border p-2 text-left text-sm transition-colors",
                  k === draft.kind ? "border-foreground bg-muted" : "hover:bg-muted/50",
                )}
              >
                <span className="font-medium">{TILE_KIND_INFO[k].label}</span>
                <span className="text-muted-foreground text-xs">
                  {TILE_KIND_INFO[k].description}
                </span>
              </button>
            ))}
          </div>
        </fieldset>

        {draft.kind === "inbox" ? (
          <div className="grid gap-1">
            <Label htmlFor="tile-days">Days</Label>
            <Input
              id="tile-days"
              type="number"
              min={1}
              max={365}
              className="w-32"
              placeholder={String(DEFAULT_INBOX_DAYS)}
              value={draft.days}
              onChange={(e) => set({ days: e.target.value })}
            />
            <p className="text-muted-foreground text-xs">
              The window for "routed by rule, model or hand".
            </p>
          </div>
        ) : (
          <QueryFields draft={draft} type={type} set={set} />
        )}
      </div>

      <div className="grid content-start gap-2">
        <span className="text-sm font-medium">Preview</span>
        {problem ? (
          <p className="text-muted-foreground border border-dashed p-3 text-xs">{problem}.</p>
        ) : preview.error ? (
          <Alert variant="destructive">
            <AlertDescription className="break-words">
              {errorMessage(preview.error)}
            </AlertDescription>
          </Alert>
        ) : preview.data ? (
          <Card size="sm" className={cn("min-h-40", preview.isFetching && "opacity-60")}>
            <span className="px-3 text-sm font-medium">{preview.data.tile.name}</span>
            <TileBody rendered={preview.data} />
          </Card>
        ) : (
          <p className="text-muted-foreground text-xs">Loading…</p>
        )}
      </div>

      <DialogFooter className="md:col-span-2">
        <Button type="submit" disabled={!!problem || save.isPending}>
          {save.isPending ? "Saving…" : tile ? "Save" : "Add tile"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function QueryFields({
  draft,
  type,
  set,
}: {
  draft: TileDraft;
  type: TypeDef | undefined;
  set: (patch: Partial<TileDraft>) => void;
}) {
  const fields = type?.fields ?? [];
  const sortable = fields.filter((f) => uiFor(f.kind).sortable);
  const date = firstDateField(fields);
  const sample = fields.find((f) => !f.hidden)?.key ?? "key";
  return (
    <>
      <div className="grid gap-1">
        <Label htmlFor="tile-filter">Filter (optional)</Label>
        <Textarea
          id="tile-filter"
          className="min-h-16 font-mono text-xs"
          spellCheck={false}
          placeholder={date ? `${dataPath(date.key)} <= today` : `$exists(${dataPath(sample)})`}
          value={draft.filter}
          onChange={(e) => set({ filter: e.target.value })}
        />
        <p className="text-muted-foreground text-xs">
          A JSONata condition; only records where it's <code>true</code> count. Inputs:{" "}
          <code>record.title</code>, <code>record.data.&lt;key&gt;</code>, <code>today</code>{" "}
          (YYYY-MM-DD in your time zone) and <code>now</code> (an ISO timestamp).
          {fields.length > 0 && (
            <>
              {" "}
              Keys:{" "}
              {fields.map((f, i) => (
                <span key={f.id}>
                  {i > 0 && ", "}
                  <code>{f.key}</code>
                </span>
              ))}
              .
            </>
          )}
        </p>
      </div>

      {draft.kind === "records" && (
        <div className="grid gap-1">
          <Label htmlFor="tile-template">Line (optional)</Label>
          <Textarea
            id="tile-template"
            className="min-h-16 font-mono text-xs"
            spellCheck={false}
            placeholder={`${dataPath(sample)} & " · " & $substring(record.createdAt, 0, 10)`}
            value={draft.template}
            onChange={(e) => set({ template: e.target.value })}
          />
          <p className="text-muted-foreground text-xs">
            JSONata for one line under each title, with the same inputs as the filter.
          </p>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-[1fr_8rem_6rem]">
        <div className="grid gap-1">
          <Label htmlFor="tile-sort">Sort</Label>
          <NativeSelect
            id="tile-sort"
            className="w-full"
            value={draft.sortField}
            onChange={(e) => set({ sortField: e.target.value })}
          >
            <NativeSelectOption value="">Default (last updated first)</NativeSelectOption>
            {SYSTEM_TILE_SORTS.map((s) => (
              <NativeSelectOption key={s.value} value={s.value}>
                {s.label}
              </NativeSelectOption>
            ))}
            {sortable.map((f) => (
              <NativeSelectOption key={f.id} value={f.key}>
                {f.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1">
          <Label htmlFor="tile-dir">Direction</Label>
          <NativeSelect
            id="tile-dir"
            className="w-full"
            value={draft.sortDir}
            disabled={!draft.sortField}
            onChange={(e) => set({ sortDir: e.target.value === "asc" ? "asc" : "desc" })}
          >
            <NativeSelectOption value="asc">Ascending</NativeSelectOption>
            <NativeSelectOption value="desc">Descending</NativeSelectOption>
          </NativeSelect>
        </div>
        {draft.kind === "records" && (
          <div className="grid gap-1">
            <Label htmlFor="tile-limit">Show</Label>
            <Input
              id="tile-limit"
              type="number"
              min={1}
              max={50}
              placeholder={String(DEFAULT_RECORDS_LIMIT)}
              value={draft.limit}
              onChange={(e) => set({ limit: e.target.value })}
            />
          </div>
        )}
      </div>
    </>
  );
}
