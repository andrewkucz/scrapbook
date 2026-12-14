import { createFileRoute } from "@tanstack/react-router";

import { DigestEditor } from "@/components/digest-editor";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/digests/new")({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(orpc.destinations.list.queryOptions({ input: {} })),
      context.queryClient.ensureQueryData(orpc.dashboard.tiles.queryOptions()),
    ]),
  component: NewDigest,
});

function NewDigest() {
  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <h1 className="text-2xl font-semibold">New digest</h1>
      <DigestEditor />
    </div>
  );
}
