import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { buttonVariants } from "@scrapbook/ui/components/button";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute, notFound } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { DeleteButton } from "@/components/confirm-dialog";
import { DigestEditor } from "@/components/digest-editor";
import { lastFiredLabel } from "@/lib/automation";
import { scheduleLabel } from "@/lib/digests";
import { errorMessage } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/digests/$digestId")({
  loader: async ({ context, params }) => {
    const [digests] = await Promise.all([
      context.queryClient.ensureQueryData(orpc.digests.list.queryOptions()),
      context.queryClient.ensureQueryData(orpc.destinations.list.queryOptions({ input: {} })),
      context.queryClient.ensureQueryData(orpc.dashboard.tiles.queryOptions()),
    ]);
    if (!digests.some((d) => d.id === params.digestId)) throw notFound();
  },
  notFoundComponent: () => (
    <p className="text-muted-foreground p-4 text-sm">
      This digest doesn't exist (any more). <Link to="/digests">All digests</Link>
    </p>
  ),
  component: EditDigest,
});

function EditDigest() {
  const { digestId } = Route.useParams();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const { data: digests } = useSuspenseQuery(orpc.digests.list.queryOptions());
  const digest = digests.find((d) => d.id === digestId);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const remove = useMutation({
    mutationFn: () => client.digests.delete({ id: digestId }),
    onMutate: () => setDeleteError(null),
    onSuccess: async () => {
      toast.success(`Deleted ${digest?.name ?? "the digest"}`);
      await navigate({ to: "/digests" });
      await queryClient.invalidateQueries({ queryKey: orpc.digests.key() });
    },
    onError: (e) => setDeleteError(errorMessage(e)),
  });

  if (!digest) return null;
  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{digest.name}</h1>
        <span className="text-muted-foreground text-sm">
          {scheduleLabel(digest)}
          {digest.enabled ? "" : " · disabled"} · last sent{" "}
          {digest.lastRunId ? (
            <Link
              to="/runs/$runId"
              params={{ runId: digest.lastRunId }}
              className="hover:underline"
              title={digest.lastSentAt ? new Date(digest.lastSentAt).toLocaleString() : undefined}
            >
              {lastFiredLabel(digest.lastSentAt)}
            </Link>
          ) : (
            lastFiredLabel(digest.lastSentAt)
          )}
        </span>
        <span className="ml-auto flex gap-2">
          <Link
            to="/runs"
            search={{ destinationId: digest.destinationId }}
            className={buttonVariants({ variant: "outline" })}
          >
            Destination runs
          </Link>
          <DeleteButton
            title={`Delete ${digest.name}?`}
            pending={remove.isPending}
            onConfirm={() => remove.mutate()}
          >
            It stops being sent. Runs it started stay in the job log.
          </DeleteButton>
        </span>
      </div>
      {deleteError && (
        <Alert variant="destructive">
          <AlertTitle>Not deleted</AlertTitle>
          <AlertDescription>{deleteError}</AlertDescription>
        </Alert>
      )}
      <DigestEditor key={digest.id} digest={digest} />
    </div>
  );
}
