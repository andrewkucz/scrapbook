import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";

import Loader from "@/components/loader";
import { RecordForm } from "@/components/record-form";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/records/$recordId")({
  loader: async ({ context, params }) => {
    const record = await context.queryClient.ensureQueryData(
      orpc.records.get.queryOptions({ input: { id: params.recordId } }),
    );
    if (record.typeId) {
      await context.queryClient.ensureQueryData(
        orpc.types.get.queryOptions({ input: { id: record.typeId } }),
      );
    }
  },
  component: RecordPage,
});

function RecordPage() {
  const { recordId } = Route.useParams();
  const { data: record } = useSuspenseQuery(
    orpc.records.get.queryOptions({ input: { id: recordId } }),
  );
  const type = useQuery({
    ...orpc.types.get.queryOptions({ input: { id: record.typeId ?? "" } }),
    enabled: !!record.typeId,
  });

  return (
    <div className="mx-auto grid w-full max-w-2xl content-start gap-4 p-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">{record.title ?? "Untitled"}</h1>
        {type.data && (
          <Link
            to="/types/$typeId"
            params={{ typeId: type.data.id }}
            className="text-muted-foreground text-sm"
          >
            {type.data.icon} {type.data.name}
          </Link>
        )}
      </div>
      <p className="text-muted-foreground text-xs">
        Created {new Date(record.createdAt).toLocaleString()} · updated{" "}
        {new Date(record.updatedAt).toLocaleString()}
      </p>
      {!record.typeId ? (
        <pre className="bg-muted overflow-auto p-2 text-xs">
          {JSON.stringify(record.data, null, 2)}
        </pre>
      ) : type.data ? (
        // Remount after a type edit so the form reflects the current fields.
        <RecordForm key={`${record.id}-${type.data.version}`} type={type.data} record={record} />
      ) : (
        <Loader />
      )}
    </div>
  );
}
