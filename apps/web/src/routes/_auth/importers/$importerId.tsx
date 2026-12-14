import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute, notFound } from "@tanstack/react-router";
import { Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { DeleteButton } from "@/components/confirm-dialog";
import { FileDrop, type PickedFile } from "@/components/file-drop";
import { ImportRunsTable } from "@/components/import-runs";
import { ImporterEditor } from "@/components/importer-editor";
import { errorMessage, isNotFound } from "@/lib/errors";
import { POLL_MS } from "@/lib/integrations";
import { importRunSummary, isTransferPending } from "@/lib/transfer";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/importers/$importerId")({
  loader: async ({ context, params }) => {
    try {
      await Promise.all([
        context.queryClient.ensureQueryData(
          orpc.importers.get.queryOptions({ input: { id: params.importerId } }),
        ),
        context.queryClient.ensureQueryData(orpc.types.list.queryOptions()),
      ]);
    } catch (e) {
      if (isNotFound(e)) throw notFound();
      throw e;
    }
  },
  notFoundComponent: () => (
    <p className="text-muted-foreground p-4 text-sm">
      This importer doesn't exist (any more). <Link to="/importers">All importers</Link>
    </p>
  ),
  component: ImporterPage,
});

function ImporterPage() {
  const { importerId } = Route.useParams();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const { data: importer } = useSuspenseQuery(
    orpc.importers.get.queryOptions({ input: { id: importerId } }),
  );
  const runs = useQuery({
    ...orpc.importers.runs.queryOptions({ input: { id: importerId } }),
    refetchInterval: (q) =>
      q.state.data?.some((r) => isTransferPending(r.status)) ? POLL_MS : false,
  });

  // When the latest run finishes, say how it went and refresh what it changed.
  const latest = runs.data?.[0];
  const pending = !!latest && isTransferPending(latest.status);
  const wasPending = useRef(pending);
  useEffect(() => {
    if (wasPending.current && !pending && latest) {
      if (latest.status === "failed") toast.error(`Import failed: ${latest.error ?? "unknown"}`);
      else toast.success(`Imported: ${importRunSummary(latest)}`);
      void queryClient.invalidateQueries({ queryKey: orpc.importers.key() });
      void queryClient.invalidateQueries({ queryKey: orpc.records.key() });
      void queryClient.invalidateQueries({ queryKey: orpc.types.key() });
    }
    wasPending.current = pending;
  }, [pending, latest, queryClient]);

  const [deleteError, setDeleteError] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: () => client.importers.delete({ id: importerId }),
    onMutate: () => setDeleteError(null),
    onSuccess: async () => {
      toast.success(`Deleted ${importer.name}`);
      await navigate({ to: "/importers" });
      await queryClient.invalidateQueries({ queryKey: orpc.importers.key() });
    },
    onError: (e) => setDeleteError(errorMessage(e)),
  });

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{importer.name}</h1>
        <span className="text-muted-foreground text-sm">
          into {importer.typeName ?? "a deleted type"}
          {importer.matchField ? (
            <>
              {" "}
              · matched on <code>{importer.matchField}</code>
            </>
          ) : (
            " · always adds"
          )}
        </span>
        <span className="ml-auto">
          <DeleteButton
            title={`Delete ${importer.name}?`}
            pending={remove.isPending}
            onConfirm={() => remove.mutate()}
          >
            Its run history goes too. Records it imported stay.
          </DeleteButton>
        </span>
      </div>
      {deleteError && (
        <Alert variant="destructive">
          <AlertTitle>Not deleted</AlertTitle>
          <AlertDescription>{deleteError}</AlertDescription>
        </Alert>
      )}

      <RunWithFile importerId={importerId} busy={pending} />

      <section className="grid gap-2">
        <h2 className="text-lg font-semibold">Runs</h2>
        <div className="overflow-x-auto border">
          {runs.data ? (
            <ImportRunsTable runs={runs.data} />
          ) : (
            <p className="text-muted-foreground p-3 text-sm">Loading…</p>
          )}
        </div>
      </section>

      <section className="grid gap-2">
        <h2 className="text-lg font-semibold">Configuration</h2>
        <ImporterEditor key={importer.updatedAt} importer={importer} />
      </section>
    </div>
  );
}

function RunWithFile({ importerId, busy }: { importerId: string; busy: boolean }) {
  const queryClient = useQueryClient();
  const [file, setFile] = useState<PickedFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: (f: PickedFile) =>
      client.importers.run({ id: importerId, file: f.text, filename: f.name }),
    onMutate: () => setError(null),
    onSuccess: async () => {
      setFile(null);
      toast.success("Import queued");
      await queryClient.invalidateQueries({ queryKey: orpc.importers.key() });
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Run with a file</CardTitle>
        <CardDescription>
          Imports in the background with the saved mapping. Use the preview below to check a new
          file first.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <FileDrop file={file} onFile={setFile} disabled={run.isPending} />
        <Button
          className="justify-self-start"
          disabled={!file || run.isPending || busy}
          onClick={() => file && run.mutate(file)}
        >
          <Play /> {busy ? "An import is running…" : "Import"}
        </Button>
      </CardContent>
    </Card>
  );
}
