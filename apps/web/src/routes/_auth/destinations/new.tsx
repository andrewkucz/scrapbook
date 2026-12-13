import { createFileRoute } from "@tanstack/react-router";

import { DestinationEditor, prefetchActions } from "@/components/destination-editor";
import { orpc } from "@/utils/orpc";

type NewSearch = { actionId?: string; typeId?: string };

export const Route = createFileRoute("/_auth/destinations/new")({
  // `actionId` comes from "Create destination" on a connector's action, `typeId` from a record.
  validateSearch: (s: Record<string, unknown>): NewSearch => ({
    actionId: typeof s.actionId === "string" && s.actionId ? s.actionId : undefined,
    typeId: typeof s.typeId === "string" && s.typeId ? s.typeId : undefined,
  }),
  loaderDeps: ({ search }) => ({ actionId: search.actionId }),
  loader: async ({ context, deps }) => {
    const [connectors] = await Promise.all([
      context.queryClient.ensureQueryData(orpc.connectors.list.queryOptions()),
      context.queryClient.ensureQueryData(orpc.types.list.queryOptions()),
    ]);
    await prefetchActions(context.queryClient, connectors, deps.actionId);
  },
  component: NewDestination,
});

function NewDestination() {
  const { actionId, typeId } = Route.useSearch();
  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <h1 className="text-2xl font-semibold">New destination</h1>
      <DestinationEditor initialActionId={actionId} initialTypeId={typeId} />
    </div>
  );
}
