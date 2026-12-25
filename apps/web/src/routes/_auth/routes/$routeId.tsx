import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute, notFound } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { DeleteButton } from "@/components/confirm-dialog";
import { RouteEditor } from "@/components/route-editor";
import { errorMessage, isConflict } from "@/lib/errors";
import { routePathLabel } from "@/lib/inbox";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/routes/$routeId")({
  loader: async ({ context, params }) => {
    const [routes] = await Promise.all([
      context.queryClient.ensureQueryData(orpc.routes.list.queryOptions()),
      context.queryClient.ensureQueryData(orpc.types.list.queryOptions()),
      context.queryClient.ensureQueryData(orpc.destinations.list.queryOptions({ input: {} })),
    ]);
    if (!routes.some((r) => r.id === params.routeId)) throw notFound();
  },
  notFoundComponent: () => (
    <p className="text-muted-foreground p-4 text-sm">
      This route doesn't exist (any more). <Link to="/routes">All routes</Link>
    </p>
  ),
  component: EditRoute,
});

function EditRoute() {
  const { routeId } = Route.useParams();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const { data: routes } = useSuspenseQuery(orpc.routes.list.queryOptions());
  const route = routes.find((r) => r.id === routeId);
  const children = routes.filter((r) => r.parentId === routeId).length;
  const [deleteError, setDeleteError] = useState<{ message: string; conflict: boolean } | null>(
    null,
  );

  const remove = useMutation({
    mutationFn: () => client.routes.delete({ id: routeId }),
    onMutate: () => setDeleteError(null),
    onSuccess: async () => {
      toast.success(`Deleted ${route?.label ?? "the category"}`);
      await navigate({ to: "/routes" });
      await queryClient.invalidateQueries({ queryKey: orpc.routes.key() });
    },
    onError: (e) => setDeleteError({ message: errorMessage(e), conflict: isConflict(e) }),
  });

  if (!route) return null;
  return (
    <div className="mx-auto grid w-full max-w-3xl content-start gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{routePathLabel(route)}</h1>
        <span className="ml-auto">
          <DeleteButton
            title={`Delete ${route.label}?`}
            pending={remove.isPending}
            onConfirm={() => remove.mutate()}
          >
            {children > 0
              ? `Its ${children} child ${children === 1 ? "category is" : "categories are"} deleted too. `
              : ""}
            Records and sends it created stay. Categories that rules use can't be deleted.
          </DeleteButton>
        </span>
      </div>
      {deleteError && (
        <Alert variant="destructive">
          <AlertTitle>Not deleted</AlertTitle>
          <AlertDescription>
            {deleteError.message}
            {deleteError.conflict && (
              <>
                {" "}
                <Link to="/rules" className="underline">
                  Open the rules
                </Link>
              </>
            )}
          </AlertDescription>
        </Alert>
      )}
      <RouteEditor key={route.id} route={route} />
    </div>
  );
}
