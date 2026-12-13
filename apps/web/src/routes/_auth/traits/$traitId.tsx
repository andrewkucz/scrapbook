import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, notFound } from "@tanstack/react-router";

import { TraitEditor } from "@/components/trait-editor";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/traits/$traitId")({
  loader: async ({ context, params }) => {
    const traits = await context.queryClient.ensureQueryData(orpc.traits.list.queryOptions());
    if (!traits.some((t) => t.id === params.traitId)) throw notFound();
  },
  component: EditTrait,
});

function EditTrait() {
  const { traitId } = Route.useParams();
  const { data: traits } = useSuspenseQuery(orpc.traits.list.queryOptions());
  const trait = traits.find((t) => t.id === traitId);
  if (!trait) return <p className="p-4">Trait not found.</p>;
  return <TraitEditor key={`${trait.id}-${trait.version}`} trait={trait} />;
}
