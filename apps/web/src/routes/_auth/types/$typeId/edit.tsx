import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { AddTraitButton, TraitUpdatesNotice } from "@/components/trait-diff-dialog";
import { TypeEditor } from "@/components/type-editor";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/types/$typeId/edit")({
  loader: ({ context, params }) =>
    Promise.all([
      context.queryClient.ensureQueryData(
        orpc.types.get.queryOptions({ input: { id: params.typeId } }),
      ),
      // Trait names for the "from <trait>" badges.
      context.queryClient.ensureQueryData(orpc.traits.list.queryOptions()),
    ]),
  component: EditType,
});

function EditType() {
  const { typeId } = Route.useParams();
  const { data: type } = useSuspenseQuery(orpc.types.get.queryOptions({ input: { id: typeId } }));
  // Remount when the saved version changes so the editor starts from fresh data.
  return (
    <TypeEditor
      key={`${type.id}-${type.version}-${type.updatedAt}`}
      type={type}
      notices={<TraitUpdatesNotice typeId={type.id} />}
      actions={<AddTraitButton typeId={type.id} />}
    />
  );
}
