import { createFileRoute } from "@tanstack/react-router";

import { TriggerEditor } from "@/components/trigger-editor";
import { parseTriggersNewSearch } from "@/lib/automation";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/triggers/new")({
  // `typeId` comes from "Add trigger" on a type's page.
  validateSearch: parseTriggersNewSearch,
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(orpc.types.list.queryOptions()),
      context.queryClient.ensureQueryData(orpc.destinations.list.queryOptions({ input: {} })),
    ]),
  component: NewTrigger,
});

function NewTrigger() {
  const { typeId } = Route.useSearch();
  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <h1 className="text-2xl font-semibold">New trigger</h1>
      <TriggerEditor initialTypeId={typeId} />
    </div>
  );
}
