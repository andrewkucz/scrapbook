import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute, notFound } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { DeleteButton } from "@/components/confirm-dialog";
import { DownloadExportButton, ExporterEditor } from "@/components/exporter-editor";
import { errorMessage, isNotFound } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/exporters/$exporterId")({
  loader: async ({ context, params }) => {
    try {
      await Promise.all([
        context.queryClient.ensureQueryData(
          orpc.exporters.get.queryOptions({ input: { id: params.exporterId } }),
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
      This exporter doesn't exist (any more). <Link to="/exporters">All exporters</Link>
    </p>
  ),
  component: ExporterPage,
});

function ExporterPage() {
  const { exporterId } = Route.useParams();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const { data: exporter } = useSuspenseQuery(
    orpc.exporters.get.queryOptions({ input: { id: exporterId } }),
  );
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: () => client.exporters.delete({ id: exporterId }),
    onMutate: () => setDeleteError(null),
    onSuccess: async () => {
      toast.success(`Deleted ${exporter.name}`);
      await navigate({ to: "/exporters" });
      await queryClient.invalidateQueries({ queryKey: orpc.exporters.key() });
    },
    onError: (e) => setDeleteError(errorMessage(e)),
  });

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{exporter.name}</h1>
        <span className="text-muted-foreground text-sm">
          {exporter.typeName ?? "Deleted type"} · {exporter.format.toUpperCase()}
        </span>
        <span className="ml-auto flex gap-2">
          <DownloadExportButton exporterId={exporter.id} />
          <DeleteButton
            title={`Delete ${exporter.name}?`}
            pending={remove.isPending}
            onConfirm={() => remove.mutate()}
          >
            Only the configuration goes; records aren't touched.
          </DeleteButton>
        </span>
      </div>
      {deleteError && (
        <Alert variant="destructive">
          <AlertTitle>Not deleted</AlertTitle>
          <AlertDescription>{deleteError}</AlertDescription>
        </Alert>
      )}
      <ExporterEditor key={exporter.updatedAt} exporter={exporter} />
    </div>
  );
}
