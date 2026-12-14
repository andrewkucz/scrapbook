import type { Workspace, WorkspaceExport } from "@scrapbook/contract";
import { Button, buttonVariants } from "@scrapbook/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute, useRouter } from "@tanstack/react-router";
import { Archive, ArchiveRestore, Download, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { RawFileDrop } from "@/components/file-drop";
import { TransferStatusBadge } from "@/components/import-runs";
import { errorMessage } from "@/lib/errors";
import { POLL_MS } from "@/lib/integrations";
import { RESTORE_ACCEPT, restoreCounts, restoreFileProblem } from "@/lib/restore";
import {
  DEFAULT_EXPORT_KEEP,
  EXPORT_SCHEDULES,
  exportCountsLabel,
  formatBytes,
  isTransferPending,
  parseKeep,
} from "@/lib/transfer";
import { useSwitchWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/settings/export")({
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(orpc.exports.list.queryOptions({ input: {} })),
  component: ExportSettingsPage,
});

function ExportSettingsPage() {
  const { me } = Route.useRouteContext();
  const workspace = me.workspaces.find((w) => w.id === me.currentWorkspaceId);
  if (!workspace) return null;
  return (
    <div className="mx-auto grid w-full max-w-4xl content-start gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">Workspace export</h1>
        <Link to="/settings/workspace" className="text-muted-foreground text-sm underline">
          Workspace settings
        </Link>
      </div>
      <p className="text-muted-foreground text-sm">
        A zip of {workspace.name}: <code>workspace.json</code> (types, records, routes, rules,
        views, destinations, triggers, importers and exporters; never accounts or credentials), one
        CSV per type, and one Markdown note per record that Obsidian can read. For files another app
        imports, use an <Link to="/exporters">exporter</Link>.
      </p>
      <Exports />
      <Schedule key={workspace.id} workspace={workspace} />
      <Restore currentWorkspaceId={workspace.id} />
    </div>
  );
}

function Exports() {
  const queryClient = useQueryClient();
  const { data: exports } = useSuspenseQuery({
    ...orpc.exports.list.queryOptions({ input: {} }),
    refetchInterval: (q) =>
      q.state.data?.some((x) => isTransferPending(x.status)) ? POLL_MS : false,
  });

  const pending = exports.some((x) => isTransferPending(x.status));
  const wasPending = useRef(pending);
  useEffect(() => {
    if (wasPending.current && !pending) {
      const latest = exports[0];
      if (latest?.status === "done") toast.success("Export ready to download");
      else if (latest?.status === "failed") toast.error(`Export failed: ${latest.error ?? ""}`);
    }
    wasPending.current = pending;
  }, [pending, exports]);

  const create = useMutation({
    mutationFn: () => client.exports.create({}),
    onSuccess: async () => {
      toast.success("Export started");
      await queryClient.invalidateQueries({ queryKey: orpc.exports.key() });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="grid gap-1">
          <CardTitle>Exports</CardTitle>
          <CardDescription>
            Manual exports stay until you delete them; scheduled ones are pruned to the newest few.
          </CardDescription>
        </div>
        <Button disabled={create.isPending || pending} onClick={() => create.mutate()}>
          <Archive /> {pending ? "Exporting…" : "Export now"}
        </Button>
      </CardHeader>
      <CardContent>
        {exports.length === 0 ? (
          <p className="text-muted-foreground text-sm">No exports yet.</p>
        ) : (
          <div className="overflow-x-auto border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Status</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead>Contents</TableHead>
                  <TableHead className="text-right">Size</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {exports.map((x) => (
                  <ExportRow key={x.id} item={x} />
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ExportRow({ item }: { item: WorkspaceExport }) {
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const remove = useMutation({
    mutationFn: () => client.exports.delete({ id: item.id }),
    onSuccess: async () => {
      toast.success("Export deleted");
      await queryClient.invalidateQueries({ queryKey: orpc.exports.key() });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <TableRow>
      <TableCell>
        <span className="flex items-center gap-2">
          <TransferStatusBadge status={item.status} />
          {item.trigger === "scheduled" && (
            <span className="text-muted-foreground text-xs">scheduled</span>
          )}
        </span>
        {item.error && <p className="text-destructive mt-1 text-xs">{item.error}</p>}
      </TableCell>
      <TableCell className="text-xs whitespace-nowrap">
        {new Date(item.createdAt).toLocaleString()}
      </TableCell>
      <TableCell className="text-xs">
        {item.status === "done" ? exportCountsLabel(item.counts) : "—"}
      </TableCell>
      <TableCell className="text-right text-xs tabular-nums">{formatBytes(item.bytes)}</TableCell>
      <TableCell className="text-right whitespace-nowrap">
        {item.downloadPath && item.status === "done" && (
          // Session-authenticated, so a plain link downloads it.
          <a
            href={item.downloadPath}
            download={item.filename ?? undefined}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <Download /> Download
          </a>
        )}
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Delete export"
          className="ml-1"
          disabled={remove.isPending || isTransferPending(item.status)}
          onClick={() => setConfirm(true)}
        >
          <Trash2 />
        </Button>
        <ConfirmDialog
          open={confirm}
          onOpenChange={setConfirm}
          title="Delete this export?"
          confirmLabel="Delete"
          destructive
          pending={remove.isPending}
          onConfirm={() => {
            setConfirm(false);
            remove.mutate();
          }}
        >
          The zip file is removed from the server.
        </ConfirmDialog>
      </TableCell>
    </TableRow>
  );
}

function Schedule({ workspace }: { workspace: Workspace }) {
  const router = useRouter();
  const [schedule, setSchedule] = useState(workspace.settings.exportSchedule ?? "off");
  const [keep, setKeep] = useState(String(workspace.settings.exportKeep ?? DEFAULT_EXPORT_KEEP));
  const keepValue = parseKeep(keep);

  const save = useMutation({
    mutationFn: () =>
      client.workspaces.update({
        id: workspace.id,
        settings: { exportSchedule: schedule, exportKeep: keepValue ?? DEFAULT_EXPORT_KEEP },
      }),
    onSuccess: async () => {
      toast.success("Schedule saved");
      await router.invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Schedule</CardTitle>
        <CardDescription>
          Scheduled exports run from an hourly check, so a daily one starts within the hour it's
          due.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-wrap items-end gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (keepValue !== null) save.mutate();
          }}
        >
          <div className="grid gap-1">
            <Label htmlFor="export-schedule">Export automatically</Label>
            <NativeSelect
              id="export-schedule"
              value={schedule}
              onChange={(e) => setSchedule(e.target.value as typeof schedule)}
            >
              {EXPORT_SCHEDULES.map((s) => (
                <NativeSelectOption key={s.value} value={s.value}>
                  {s.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="export-keep">Keep the newest</Label>
            <Input
              id="export-keep"
              type="number"
              min={1}
              max={100}
              className="w-24"
              value={keep}
              disabled={schedule === "off"}
              aria-invalid={keepValue === null || undefined}
              onChange={(e) => setKeep(e.target.value)}
            />
          </div>
          <Button type="submit" disabled={save.isPending || keepValue === null}>
            Save
          </Button>
          {keepValue === null && (
            <p className="text-destructive w-full text-xs">A whole number from 1 to 100.</p>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

/** Upload an export (zip or workspace.json) and restore it as a new workspace (ADR 0026). */
function Restore({ currentWorkspaceId }: { currentWorkspaceId: string }) {
  const queryClient = useQueryClient();
  const switchTo = useSwitchWorkspace();
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");

  const restore = useMutation({
    mutationFn: (f: File) => client.workspaces.restore({ file: f, name: name.trim() || undefined }),
    onSuccess: async (r) => {
      setFile(null);
      setName("");
      toast.success(`Restored as ${r.workspace.name}`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.me.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.workspaces.key() }),
      ]);
    },
  });
  const result = restore.data;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Restore from an export</CardTitle>
        <CardDescription>
          Restoring always creates a new workspace; it never changes or merges into an existing one.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (file) restore.mutate(file);
          }}
        >
          <RawFileDrop
            file={file}
            onFile={(f) => {
              setFile(f);
              if (f) restore.reset();
            }}
            problem={restoreFileProblem}
            accept={RESTORE_ACCEPT}
            label="Drop an export here, or choose a file"
            hint="The export zip or its workspace.json, up to 200 MB"
            disabled={restore.isPending}
          />
          <div className="flex flex-wrap items-end gap-3">
            <div className="grid min-w-56 flex-1 gap-1">
              <Label htmlFor="restore-name">Name (optional)</Label>
              <Input
                id="restore-name"
                value={name}
                maxLength={100}
                placeholder="<exported name> (restored)"
                disabled={restore.isPending}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <Button type="submit" disabled={!file || restore.isPending}>
              <ArchiveRestore /> {restore.isPending ? "Restoring…" : "Restore"}
            </Button>
          </div>
        </form>

        {restore.isError && (
          <Alert variant="destructive">
            <AlertTitle>Not restored</AlertTitle>
            <AlertDescription className="break-words">
              {errorMessage(restore.error)}
            </AlertDescription>
          </Alert>
        )}

        {result && (
          <Alert>
            <AlertTitle>
              Restored as {result.workspace.icon} {result.workspace.name}
            </AlertTitle>
            <AlertDescription className="grid gap-3">
              <p>{restoreCounts(result.counts).join(" · ") || "The export was empty."}</p>
              {result.warnings.length > 0 && (
                <div className="grid gap-1">
                  <p className="text-foreground font-medium">
                    {result.warnings.length === 1
                      ? "1 thing needs attention"
                      : `${result.warnings.length} things need attention`}
                  </p>
                  <ul className="list-disc pl-5">
                    {result.warnings.map((w, i) => (
                      // Warnings can repeat (two rows with the same name).
                      <li key={`${i}:${w}`}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}
              {result.workspace.id === currentWorkspaceId ? (
                <p>You're in it now.</p>
              ) : (
                <div>
                  <Button size="sm" onClick={() => void switchTo(result.workspace.id)}>
                    Switch to {result.workspace.name}
                  </Button>
                </div>
              )}
            </AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}
