import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute, notFound } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { DeleteButton } from "@/components/confirm-dialog";
import { EnricherEditor, EnricherTestPanel } from "@/components/enricher-editor";
import { errorMessage, isNotFound } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/enrichers/$enricherId")({
  loader: async ({ context, params }) => {
    try {
      await Promise.all([
        context.queryClient.ensureQueryData(
          orpc.enrichers.get.queryOptions({ input: { id: params.enricherId } }),
        ),
        context.queryClient.ensureQueryData(orpc.types.list.queryOptions()),
        context.queryClient.ensureQueryData(orpc.enrichers.presets.queryOptions({ input: {} })),
      ]);
    } catch (e) {
      if (isNotFound(e)) throw notFound();
      throw e;
    }
  },
  notFoundComponent: () => (
    <p className="text-muted-foreground p-4 text-sm">
      This enricher doesn't exist (any more). <Link to="/enrichers">All enrichers</Link>
    </p>
  ),
  component: EnricherPage,
});

function EnricherPage() {
  const { enricherId } = Route.useParams();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const { data: enricher } = useSuspenseQuery(
    orpc.enrichers.get.queryOptions({ input: { id: enricherId } }),
  );
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: () => client.enrichers.delete({ id: enricherId }),
    onMutate: () => setDeleteError(null),
    onSuccess: async () => {
      toast.success(`Deleted ${enricher.name}`);
      await navigate({ to: "/enrichers" });
      await queryClient.invalidateQueries({ queryKey: orpc.enrichers.key() });
    },
    onError: (e) => setDeleteError(errorMessage(e)),
  });

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{enricher.name}</h1>
        <span className="text-muted-foreground text-sm">
          {enricher.typeName ?? "Deleted type"} · <code>{enricher.provider}</code> · {enricher.kind}
        </span>
        <span className="ml-auto">
          <DeleteButton
            title={`Delete ${enricher.name}?`}
            pending={remove.isPending}
            onConfirm={() => remove.mutate()}
          >
            Values it filled and refs it stored stay on the records.
          </DeleteButton>
        </span>
      </div>
      {deleteError && (
        <Alert variant="destructive">
          <AlertTitle>Not deleted</AlertTitle>
          <AlertDescription>{deleteError}</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <EnricherEditor key={enricher.updatedAt} enricher={enricher} />
        <div className="xl:sticky xl:top-4 xl:self-start">
          <EnricherTestPanel enricher={enricher} />
        </div>
      </div>
    </div>
  );
}
