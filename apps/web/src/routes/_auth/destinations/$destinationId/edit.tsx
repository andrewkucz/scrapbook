import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { DestinationEditor, prefetchActions } from "@/components/destination-editor";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/destinations/$destinationId/edit")({
  loader: async ({ context, params }) => {
    const [destination, connectors] = await Promise.all([
      context.queryClient.ensureQueryData(
        orpc.destinations.get.queryOptions({ input: { id: params.destinationId } }),
      ),
      context.queryClient.ensureQueryData(orpc.connectors.list.queryOptions()),
      context.queryClient.ensureQueryData(orpc.types.list.queryOptions()),
    ]);
    await prefetchActions(context.queryClient, connectors, destination.actionId);
  },
  component: EditDestination,
});

function EditDestination() {
  const { destinationId } = Route.useParams();
  const { data: destination } = useSuspenseQuery(
    orpc.destinations.get.queryOptions({ input: { id: destinationId } }),
  );
  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <h1 className="text-2xl font-semibold">Edit {destination.name}</h1>
      <DestinationEditor key={destination.updatedAt} destination={destination} />
    </div>
  );
}
