import { createFileRoute } from "@tanstack/react-router";

import { TraitEditor } from "@/components/trait-editor";

export const Route = createFileRoute("/_auth/traits/new")({
  component: () => <TraitEditor />,
});
