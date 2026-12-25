import { createFileRoute } from "@tanstack/react-router";

import { RouteEditor } from "@/components/route-editor";
import { orpc } from "@/utils/orpc";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const Route = createFileRoute("/_auth/routes/new")({
  validateSearch: (s: Record<string, unknown>): { parentId?: string } => ({
    parentId: typeof s.parentId === "string" && UUID.test(s.parentId) ? s.parentId : undefined,
  }),
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(orpc.routes.list.queryOptions()),
      context.queryClient.ensureQueryData(orpc.types.list.queryOptions()),
      context.queryClient.ensureQueryData(orpc.destinations.list.queryOptions({ input: {} })),
    ]),
  component: NewRoute,
});

function NewRoute() {
  const { parentId } = Route.useSearch();
  return (
    <div className="mx-auto grid w-full max-w-3xl content-start gap-4 p-4">
      <h1 className="text-2xl font-semibold">New category</h1>
      <RouteEditor initialParentId={parentId} />
    </div>
  );
}
