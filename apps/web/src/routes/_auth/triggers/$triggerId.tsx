import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { buttonVariants } from "@scrapbook/ui/components/button";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute, notFound } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { DeleteButton } from "@/components/confirm-dialog";
import { TriggerEditor } from "@/components/trigger-editor";
import { firesLabel, lastFiredLabel } from "@/lib/automation";
import { errorMessage } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/triggers/$triggerId")({
  loader: async ({ context, params }) => {
    const [triggers] = await Promise.all([
      context.queryClient.ensureQueryData(orpc.triggers.list.queryOptions({ input: {} })),
      context.queryClient.ensureQueryData(orpc.types.list.queryOptions()),
      context.queryClient.ensureQueryData(orpc.destinations.list.queryOptions({ input: {} })),
    ]);
    if (!triggers.some((t) => t.id === params.triggerId)) throw notFound();
  },
  notFoundComponent: () => (
    <p className="text-muted-foreground p-4 text-sm">
      This trigger doesn't exist (any more). <Link to="/triggers">All triggers</Link>
    </p>
  ),
  component: EditTrigger,
});

function EditTrigger() {
  const { triggerId } = Route.useParams();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const { data: triggers } = useSuspenseQuery(orpc.triggers.list.queryOptions({ input: {} }));
  const trigger = triggers.find((t) => t.id === triggerId);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const remove = useMutation({
    mutationFn: () => client.triggers.delete({ id: triggerId }),
    onMutate: () => setDeleteError(null),
    onSuccess: async () => {
      toast.success(`Deleted ${trigger?.name ?? "the trigger"}`);
      await navigate({ to: "/triggers" });
      await queryClient.invalidateQueries({ queryKey: orpc.triggers.key() });
    },
    onError: (e) => setDeleteError(errorMessage(e)),
  });

  if (!trigger) return null;
  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{trigger.name}</h1>
        <span className="text-muted-foreground text-sm">
          {firesLabel(trigger)} in the last 30 days
          {trigger.lastFiredAt && (
            <span title={new Date(trigger.lastFiredAt).toLocaleString()}>
              {" "}
              · last {lastFiredLabel(trigger.lastFiredAt)}
            </span>
          )}
        </span>
        <span className="ml-auto flex gap-2">
          <Link
            to="/runs"
            search={{ destinationId: trigger.destinationId }}
            className={buttonVariants({ variant: "outline" })}
          >
            Destination runs
          </Link>
          <DeleteButton
            title={`Delete ${trigger.name}?`}
            pending={remove.isPending}
            onConfirm={() => remove.mutate()}
          >
            Records stop being sent when they match. Runs it started stay in the job log.
          </DeleteButton>
        </span>
      </div>
      {deleteError && (
        <Alert variant="destructive">
          <AlertTitle>Not deleted</AlertTitle>
          <AlertDescription>{deleteError}</AlertDescription>
        </Alert>
      )}
      <TriggerEditor key={trigger.id} trigger={trigger} />
    </div>
  );
}
