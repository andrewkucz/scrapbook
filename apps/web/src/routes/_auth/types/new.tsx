import { createFileRoute } from "@tanstack/react-router";

import { TypeEditor } from "@/components/type-editor";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/types/new")({
  loader: ({ context }) => context.queryClient.ensureQueryData(orpc.traits.list.queryOptions()),
  component: () => <TypeEditor />,
});
