import type { Destination, Digest, Tile } from "@scrapbook/contract";
import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Badge } from "@scrapbook/ui/components/badge";
import { Button } from "@scrapbook/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";
import { Switch } from "@scrapbook/ui/components/switch";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, RefreshCw, Send, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import {
  DIGEST_MAPPING_EXAMPLE,
  DIGEST_MAPPING_FIELDS,
  WEEKDAYS,
  type DigestInput,
  addTileId,
  browserTimeZone,
  draftFromDigest,
  fieldIssues,
  formatHour,
  inputFromDraft,
  moveTileId,
  removeTileId,
  tilesLabel,
  timeZoneOptions,
} from "@/lib/digests";
import { errorMessage } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

import { JsonBlock } from "./json-block";

/** Sends a digest now (even when empty); the toast links to the run. */
export function useSendDigest() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (digest: Pick<Digest, "id" | "name">) => client.digests.send({ id: digest.id }),
    onSuccess: async ({ runId }, digest) => {
      toast.success(`Queued ${digest.name}`, {
        action: {
          label: "View run",
          onClick: () => void navigate({ to: "/runs/$runId", params: { runId } }),
        },
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.digests.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.runs.key() }),
      ]);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

/**
 * Create (no `digest`) or edit a digest: dashboard tiles rendered on a schedule and sent
 * through a destination. The side panels explain the mapping and preview the saved digest.
 */
export function DigestEditor({ digest }: { digest?: Digest }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const destinations = useQuery(orpc.destinations.list.queryOptions({ input: {} }));
  const tiles = useQuery(orpc.dashboard.tiles.queryOptions());

  const [draft, setDraft] = useState<DigestInput>(() => draftFromDigest(digest, ""));
  const set = <K extends keyof DigestInput>(key: K, value: DigestInput[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));
  const [error, setError] = useState<unknown>(null);
  const issues = fieldIssues(error);

  // The browser's zone is only known on the client; read it after mount so markup matches.
  const [zones, setZones] = useState<string[]>([]);
  useEffect(() => {
    setZones(timeZoneOptions());
    if (!digest) setDraft((d) => (d.timeZone ? d : { ...d, timeZone: browserTimeZone() }));
  }, [digest]);

  const destination = destinations.data?.find((d) => d.id === draft.destinationId);

  const save = useMutation({
    mutationFn: () => {
      const input = inputFromDraft(draft);
      return digest
        ? client.digests.update({ id: digest.id, ...input })
        : client.digests.create(input);
    },
    onMutate: () => setError(null),
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: orpc.digests.key() });
      if (digest) {
        toast.success("Digest saved");
      } else {
        toast.success(`Added ${saved.name}`);
        // Stay in the editor: the preview needs a saved digest.
        await navigate({ to: "/digests/$digestId", params: { digestId: saved.id } });
      }
    },
    onError: (e) => setError(e),
  });

  const canSave = !!draft.name.trim() && !!draft.destinationId && !save.isPending;

  return (
    <form
      className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSave) save.mutate();
      }}
    >
      <div className="grid content-start gap-4">
        {error !== null && (
          <Alert variant="destructive">
            <AlertTitle>Not saved</AlertTitle>
            <AlertDescription className="whitespace-pre-line">
              {errorMessage(error)}
            </AlertDescription>
          </Alert>
        )}
        <div className="grid gap-1">
          <Label htmlFor="digest-name">Name</Label>
          <Input
            id="digest-name"
            value={draft.name}
            maxLength={100}
            aria-invalid={!!issues.name}
            onChange={(e) => set("name", e.target.value)}
            placeholder="e.g. Morning digest"
          />
          <FieldIssue message={issues.name} />
        </div>

        <div className="grid gap-1">
          <Label htmlFor="digest-destination">Send through</Label>
          <NativeSelect
            id="digest-destination"
            className="w-full"
            value={draft.destinationId}
            aria-invalid={!!issues.destinationId}
            onChange={(e) => set("destinationId", e.target.value)}
          >
            <NativeSelectOption value="">Pick a destination…</NativeSelectOption>
            {destinations.data?.map((d) => (
              <NativeSelectOption key={d.id} value={d.id}>
                {d.name}
                {d.action ? "" : " (action missing)"}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <FieldIssue message={issues.destinationId} />
          <p className="text-muted-foreground text-xs">
            {destinations.data?.length === 0 ? (
              <>
                No destinations yet. <Link to="/destinations/new">Add one</Link> first, e.g. on a{" "}
                <Link to="/connectors/new" search={{ kind: "webhook" }}>
                  webhook
                </Link>
                .
              </>
            ) : destination ? (
              <>
                {destination.action?.title ?? "Its action is missing"}
                {destination.accountLabel ? ` · ${destination.accountLabel}` : ""}
              </>
            ) : (
              "The digest goes through the destination's mapping, as a normal run."
            )}
          </p>
        </div>

        <TilePicker
          tiles={tiles.data}
          tileIds={draft.tileIds}
          onChange={(ids) => set("tileIds", ids)}
          issue={issues.tileIds}
        />

        <fieldset className="grid gap-3 border p-3">
          <legend className="px-1 text-sm font-medium">Schedule</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="grid content-start gap-1">
              <Label htmlFor="digest-schedule">Every</Label>
              <NativeSelect
                id="digest-schedule"
                className="w-full"
                value={draft.schedule}
                onChange={(e) => set("schedule", e.target.value === "weekly" ? "weekly" : "daily")}
              >
                <NativeSelectOption value="daily">Day</NativeSelectOption>
                <NativeSelectOption value="weekly">Week</NativeSelectOption>
              </NativeSelect>
            </div>
            {draft.schedule === "weekly" && (
              <div className="grid content-start gap-1">
                <Label htmlFor="digest-weekday">On</Label>
                <NativeSelect
                  id="digest-weekday"
                  className="w-full"
                  value={String(draft.weekday)}
                  aria-invalid={!!issues.weekday}
                  onChange={(e) => set("weekday", Number(e.target.value))}
                >
                  {WEEKDAYS.map((day, i) => (
                    <NativeSelectOption key={day} value={String(i)}>
                      {day}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <FieldIssue message={issues.weekday} />
              </div>
            )}
            <div className="grid content-start gap-1">
              <Label htmlFor="digest-hour">At</Label>
              <NativeSelect
                id="digest-hour"
                className="w-full"
                value={String(draft.hour)}
                aria-invalid={!!issues.hour}
                onChange={(e) => set("hour", Number(e.target.value))}
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <NativeSelectOption key={h} value={String(h)}>
                    {formatHour(h)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <FieldIssue message={issues.hour} />
            </div>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="digest-zone">Time zone</Label>
            <Input
              id="digest-zone"
              list="digest-zones"
              value={draft.timeZone}
              maxLength={64}
              spellCheck={false}
              aria-invalid={!!issues.timeZone}
              onChange={(e) => set("timeZone", e.target.value)}
              placeholder="UTC"
            />
            <datalist id="digest-zones">
              {zones.map((z) => (
                <option key={z} value={z} />
              ))}
            </datalist>
            <FieldIssue message={issues.timeZone} />
            <p className="text-muted-foreground text-xs">
              An IANA zone such as <code>Europe/Berlin</code>. The hour and <code>digest.date</code>{" "}
              are local to it. Checked hourly; a digest isn't sent twice within 20 hours.
            </p>
          </div>
        </fieldset>

        <div className="grid gap-2">
          <Label className="flex items-center gap-2 text-sm font-normal">
            <Switch checked={draft.skipEmpty} onCheckedChange={(v) => set("skipEmpty", v)} />
            Skip when empty
            <span className="text-muted-foreground text-xs">
              · nothing is sent when every tile is empty; "Send now" always sends
            </span>
          </Label>
          <Label className="flex items-center gap-2 text-sm font-normal">
            <Switch checked={draft.enabled} onCheckedChange={(v) => set("enabled", v)} />
            Enabled
          </Label>
        </div>

        <div className="flex justify-end gap-2">
          <Link to="/digests" className="text-muted-foreground self-center text-sm">
            Cancel
          </Link>
          <Button type="submit" disabled={!canSave}>
            {digest ? "Save" : "Add digest"}
          </Button>
        </div>
      </div>

      <div className="grid content-start gap-4 lg:sticky lg:top-4 lg:self-start">
        {digest ? (
          <PreviewPanel digest={digest} />
        ) : (
          <Card size="sm">
            <CardHeader>
              <CardTitle>Preview</CardTitle>
              <CardDescription>Add the digest to preview what it sends.</CardDescription>
            </CardHeader>
          </Card>
        )}
        <MappingHint destination={destination} />
      </div>
    </form>
  );
}

function FieldIssue({ message }: { message: string | undefined }) {
  if (!message) return null;
  return <p className="text-destructive text-xs">{message}</p>;
}

/** Ordered tile selection over the dashboard's tiles; none picked means all, in board order. */
function TilePicker({
  tiles,
  tileIds,
  onChange,
  issue,
}: {
  tiles: Tile[] | undefined;
  tileIds: string[];
  onChange: (ids: string[]) => void;
  issue: string | undefined;
}) {
  const byId = new Map((tiles ?? []).map((t) => [t.id, t]));
  const rest = (tiles ?? []).filter((t) => !tileIds.includes(t.id));
  const total = tiles?.length ?? 0;

  return (
    <div className="grid gap-1">
      <div className="flex items-center gap-2">
        <Label htmlFor="digest-add-tile">Tiles</Label>
        <span className="text-muted-foreground text-xs">{tilesLabel(tileIds, total)}</span>
      </div>
      {tileIds.length > 0 && (
        <ol className="grid border">
          {tileIds.map((id, i) => (
            <li
              key={id}
              className="flex items-center gap-2 border-b px-2 py-1 text-sm last:border-0"
            >
              <span className="text-muted-foreground w-5 text-right text-xs tabular-nums">
                {i + 1}.
              </span>
              <span className="min-w-0 flex-1 truncate">
                {byId.get(id)?.name ?? <span className="text-muted-foreground">Deleted tile</span>}
              </span>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="Move up"
                disabled={i === 0}
                onClick={() => onChange(moveTileId(tileIds, id, -1))}
              >
                <ArrowUp />
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="Move down"
                disabled={i === tileIds.length - 1}
                onClick={() => onChange(moveTileId(tileIds, id, 1))}
              >
                <ArrowDown />
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="Remove"
                onClick={() => onChange(removeTileId(tileIds, id))}
              >
                <X />
              </Button>
            </li>
          ))}
        </ol>
      )}
      <NativeSelect
        id="digest-add-tile"
        className="w-full"
        value=""
        disabled={rest.length === 0}
        onChange={(e) => e.target.value && onChange(addTileId(tileIds, e.target.value))}
      >
        <NativeSelectOption value="">
          {total === 0
            ? "No tiles on the dashboard yet"
            : rest.length === 0
              ? "Every tile is picked"
              : tileIds.length === 0
                ? "All tiles · pick some to choose and order them…"
                : "Add a tile…"}
        </NativeSelectOption>
        {rest.map((t) => (
          <NativeSelectOption key={t.id} value={t.id}>
            {t.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <FieldIssue message={issue} />
      <p className="text-muted-foreground text-xs">
        Tiles come from the <Link to="/dashboard">dashboard</Link>. None picked sends every tile, in
        the dashboard's order.
      </p>
    </div>
  );
}

/** What the destination's mapping sees, with a link to edit it. */
function MappingHint({ destination }: { destination: Destination | undefined }) {
  const usesDigest = destination ? /\bdigest\b/.test(destination.mapping) : true;
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Destination mapping</CardTitle>
        <CardDescription>
          The destination's mapping sees <code>digest</code> instead of a record, e.g.{" "}
          <code>{DIGEST_MAPPING_EXAMPLE}</code>.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
          {DIGEST_MAPPING_FIELDS.map((f) => (
            <div key={f.key} className="contents">
              <dt>
                <code>{f.key}</code>
              </dt>
              <dd className="text-muted-foreground">{f.help}</dd>
            </div>
          ))}
        </dl>
        {destination && !usesDigest && (
          <p className="text-xs text-amber-700 dark:text-amber-400">
            {destination.name}'s mapping doesn't mention <code>digest</code> yet.
          </p>
        )}
        {destination && (
          <Link
            to="/destinations/$destinationId"
            params={{ destinationId: destination.id }}
            className="text-sm underline underline-offset-2"
          >
            Edit {destination.name}'s mapping
          </Link>
        )}
      </CardContent>
    </Card>
  );
}

/** Renders the saved digest and maps it through its destination; nothing is sent. */
function PreviewPanel({ digest }: { digest: Digest }) {
  const preview = useQuery({
    ...orpc.digests.preview.queryOptions({ input: { id: digest.id } }),
    staleTime: 0,
  });
  const send = useSendDigest();
  const data = preview.data;

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Preview
          {data && (
            <span className="text-muted-foreground text-xs font-normal">{data.payload.date}</span>
          )}
          {data?.payload.empty && <Badge variant="secondary">empty</Badge>}
          <span className="ml-auto flex gap-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={preview.isFetching}
              onClick={() => void preview.refetch()}
            >
              <RefreshCw className={preview.isFetching ? "animate-spin" : undefined} /> Refresh
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={send.isPending}
              onClick={() => send.mutate(digest)}
            >
              <Send /> Send now
            </Button>
          </span>
        </CardTitle>
        <CardDescription>
          The saved digest as it would go out now. Save to preview changes. Nothing is sent until
          you press Send now.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {preview.error && (
          <Alert variant="destructive">
            <AlertTitle>Preview failed</AlertTitle>
            <AlertDescription>{errorMessage(preview.error)}</AlertDescription>
          </Alert>
        )}
        {data && (
          <>
            <div className="grid gap-1">
              <span className="text-xs font-medium">
                <code>digest.text</code>
              </span>
              <JsonBlock value={data.payload.text} className="max-h-80" />
            </div>
            {data.issues.length > 0 && (
              <Alert variant="destructive">
                <AlertTitle>The mapping has problems</AlertTitle>
                <AlertDescription>
                  <ul className="grid gap-0.5">
                    {data.issues.map((i, n) => (
                      <li key={n}>{i.path ? `${i.path}: ${i.message}` : i.message}</li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            )}
            <div className="grid gap-1">
              <span className="text-xs font-medium">Action input</span>
              <JsonBlock
                value={data.input}
                empty="The mapping produced no input."
                className="max-h-80"
              />
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
