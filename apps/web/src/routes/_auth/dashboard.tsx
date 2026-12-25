import type { RenderedTile, Tile } from "@scrapbook/contract";
import { Button, buttonVariants } from "@scrapbook/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@scrapbook/ui/components/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@scrapbook/ui/components/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@scrapbook/ui/components/dropdown-menu";
import { Skeleton } from "@scrapbook/ui/components/skeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { ChevronDown, Mail, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { DashboardTile } from "@/components/dashboard-tile";
import { GettingStarted } from "@/components/getting-started";
import { TileEditorDialog } from "@/components/tile-editor";
import { type Starter, type TileInput, moveTile, starterTiles } from "@/lib/dashboard";
import { errorMessage } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/dashboard")({
  component: Dashboard,
});

/**
 * The device's time zone, read after mount: the dashboard renders on the client only, so
 * server and client markup never disagree about "today".
 */
function useTimeZone(): string | undefined {
  const [zone, setZone] = useState<string>();
  useEffect(() => setZone(Intl.DateTimeFormat().resolvedOptions().timeZone), []);
  return zone;
}

function Dashboard() {
  const { me } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const timeZone = useTimeZone();
  const renderOptions = orpc.dashboard.render.queryOptions({ input: { timeZone } });
  const rendered = useQuery({ ...renderOptions, enabled: !!timeZone });
  const types = useQuery(orpc.types.list.queryOptions());
  const [editing, setEditing] = useState<{ tile?: Tile } | null>(null);
  const [deleting, setDeleting] = useState<Tile | null>(null);
  const current = me.workspaces.find((w) => w.id === me.currentWorkspaceId);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: orpc.dashboard.key() });

  const add = useMutation({
    mutationFn: (tile: TileInput) => client.dashboard.create(tile),
    onSuccess: (tile) => {
      toast.success(`Added ${tile.name}`);
      return invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const reorder = useMutation({
    mutationFn: (ids: string[]) => client.dashboard.reorder({ ids }),
    onMutate: async (ids) => {
      // Move the tiles right away; the refetch confirms the order.
      await queryClient.cancelQueries({ queryKey: renderOptions.queryKey });
      queryClient.setQueryData<RenderedTile[]>(renderOptions.queryKey, (old) =>
        old ? ids.flatMap((id) => old.find((r) => r.tile.id === id) ?? []) : old,
      );
    },
    onError: (e) => toast.error(errorMessage(e)),
    onSettled: invalidate,
  });

  const remove = useMutation({
    mutationFn: (tile: Tile) => client.dashboard.delete({ id: tile.id }),
    onSuccess: () => {
      setDeleting(null);
      return invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const tiles = rendered.data ?? [];
  const ids = tiles.map((r) => r.tile.id);
  const starters = starterTiles(types.data ?? []);
  const taken = new Set(tiles.map((r) => r.tile.name));

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{current?.name ?? "Home"}</h1>
        <span className="ml-auto flex gap-2">
          <Link to="/digests" className={buttonVariants({ variant: "outline" })}>
            <Mail /> Digests
          </Link>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button />}>
              <Plus /> Add tile
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72">
              <DropdownMenuItem onClick={() => setEditing({})}>Custom tile…</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>Suggestions</DropdownMenuLabel>
                {starters.map((s) => (
                  <DropdownMenuItem
                    key={s.id}
                    disabled={add.isPending || taken.has(s.tile.name)}
                    onClick={() => add.mutate(s.tile)}
                  >
                    {s.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </div>

      <GettingStarted />

      {rendered.error ? (
        <p className="text-destructive text-sm">{errorMessage(rendered.error)}</p>
      ) : !rendered.data ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-40" />
          ))}
        </div>
      ) : tiles.length === 0 ? (
        <Starters
          starters={starters}
          pending={add.isPending}
          onAdd={(s) => add.mutate(s.tile)}
          onCustom={() => setEditing({})}
        />
      ) : (
        <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {tiles.map((r, i) => (
            <DashboardTile
              key={r.tile.id}
              rendered={r}
              canMoveLeft={i > 0}
              canMoveRight={i < tiles.length - 1}
              onEdit={() => setEditing({ tile: r.tile })}
              onMove={(by) => reorder.mutate(moveTile(ids, r.tile.id, by))}
              onDelete={() => setDeleting(r.tile)}
            />
          ))}
        </div>
      )}

      <div className="mt-4 grid items-start gap-4 md:grid-cols-2">
        <TypesCard types={types.data} />
        <SystemCard />
      </div>

      <TileEditorDialog
        tile={editing?.tile}
        open={!!editing}
        onOpenChange={(open) => !open && setEditing(null)}
        timeZone={timeZone}
      />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete ${deleting?.name ?? "tile"}?`}
        confirmLabel="Delete"
        destructive
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting)}
      >
        Only the tile goes; its records stay.
      </ConfirmDialog>
    </div>
  );
}

function Starters({
  starters,
  pending,
  onAdd,
  onCustom,
}: {
  starters: Starter[];
  pending: boolean;
  onAdd: (s: Starter) => void;
  onCustom: () => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Start your home page</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3">
        <p className="text-muted-foreground text-sm">
          Tiles show records that match a filter, a count, or what's waiting in the inbox. Pick a
          starter, or build your own.
        </p>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {starters.map((s) => (
            <button
              key={s.id}
              type="button"
              disabled={pending}
              onClick={() => onAdd(s)}
              className="hover:bg-muted/50 grid gap-0.5 border p-3 text-left text-sm transition-colors disabled:opacity-50"
            >
              <span className="flex items-center gap-1 font-medium">
                <Plus className="size-3.5" /> {s.label}
              </span>
              <span className="text-muted-foreground text-xs">{s.description}</span>
            </button>
          ))}
        </div>
        <div>
          <Button variant="outline" onClick={onCustom}>
            Custom tile…
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function TypesCard({
  types,
}: {
  types:
    | { id: string; name: string; icon: string | null; recordCount: number; invalidCount: number }[]
    | undefined;
}) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>
          <Link to="/types">Types</Link>
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-1 text-sm">
        {types?.length === 0 && (
          <span className="text-muted-foreground">
            None yet. <Link to="/types/library">Add one from the library</Link> or{" "}
            <Link to="/types/new">create your own</Link>.
          </span>
        )}
        {types?.map((t) => (
          <Link key={t.id} to="/types/$typeId" params={{ typeId: t.id }} className="flex gap-2">
            <span className="truncate">
              {t.icon} {t.name}
            </span>
            <span className="text-muted-foreground ml-auto shrink-0">
              {t.recordCount}
              {t.invalidCount > 0 ? ` · ${t.invalidCount} need fixing` : ""}
            </span>
          </Link>
        ))}
      </CardContent>
    </Card>
  );
}

/** Job runner health and a test job, tucked away. */
function SystemCard() {
  const [open, setOpen] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const ping = useMutation(
    orpc.system.ping.mutationOptions({ onSuccess: (r) => setJobId(r.jobId) }),
  );
  const job = useQuery({
    ...orpc.system.job.queryOptions({ input: { id: jobId ?? "" } }),
    enabled: !!jobId,
    refetchInterval: (q) => (q.state.data?.state === "completed" ? false : 1000),
  });
  const health = useQuery(orpc.system.health.queryOptions({ refetchInterval: 15_000 }));
  return (
    <Card size="sm">
      <Collapsible open={open} onOpenChange={setOpen}>
        <CardHeader>
          <CardTitle>
            <CollapsibleTrigger className="flex w-full items-center gap-2 text-left">
              System
              <span className="text-muted-foreground text-xs font-normal">
                jobs {health.data?.jobs.running ? "running" : "stopped"}
              </span>
              <ChevronDown
                className={`ml-auto size-4 transition-transform ${open ? "rotate-180" : ""}`}
              />
            </CollapsibleTrigger>
          </CardTitle>
        </CardHeader>
        <CollapsibleContent>
          <CardContent className="grid gap-2 pt-3 text-sm">
            <div>
              Runner: {health.data?.jobs.running ? "running" : "stopped"} · last heartbeat:{" "}
              {health.data?.jobs.lastHeartbeatAt
                ? new Date(health.data.jobs.lastHeartbeatAt).toLocaleTimeString()
                : "none yet"}
            </div>
            <div className="flex items-center gap-3">
              <Button
                size="sm"
                variant="outline"
                onClick={() => ping.mutate({ message: "hello" })}
                disabled={ping.isPending}
              >
                Send ping job
              </Button>
              {job.data && (
                <span>
                  {job.data.state}
                  {job.data.output ? ` → ${JSON.stringify(job.data.output)}` : ""}
                </span>
              )}
            </div>
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
