import { createFileRoute } from "@tanstack/react-router";

import { ImporterEditor } from "@/components/importer-editor";
import { orpc } from "@/utils/orpc";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const Route = createFileRoute("/_auth/importers/new")({
  validateSearch: (s: Record<string, unknown>): { typeId?: string } => ({
    typeId: typeof s.typeId === "string" && UUID.test(s.typeId) ? s.typeId : undefined,
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(orpc.types.list.queryOptions()),
  component: NewImporter,
});

function NewImporter() {
  const { typeId } = Route.useSearch();
  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <h1 className="text-2xl font-semibold">New importer</h1>
      <p className="text-muted-foreground text-sm">
        Pick the type to import into and a source: a CSV or JSON export, or an API URL that returns
        JSON. Scrapbook reads its columns and suggests a mapping; check the preview, then save and
        import.
      </p>
      <ImporterEditor initialTypeId={typeId} />
    </div>
  );
}
