import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";

import { RecordForm } from "@/components/record-form";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/types/$typeId/new")({
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(
      orpc.types.get.queryOptions({ input: { id: params.typeId } }),
    ),
  component: NewRecord,
});

function NewRecord() {
  const { typeId } = Route.useParams();
  const { data: type } = useSuspenseQuery(orpc.types.get.queryOptions({ input: { id: typeId } }));
  return (
    <div className="mx-auto grid w-full max-w-2xl content-start gap-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">
          New {type.icon} {type.name}
        </h1>
        <Link to="/types/$typeId" params={{ typeId }} className="text-muted-foreground text-sm">
          Back to {type.name}
        </Link>
      </div>
      <RecordForm type={type} />
    </div>
  );
}
