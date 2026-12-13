import { createFileRoute } from "@tanstack/react-router";

import { RuleEditor } from "@/components/rule-editor";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/rules/new")({
  loader: ({ context }) => context.queryClient.ensureQueryData(orpc.routes.list.queryOptions()),
  component: NewRule,
});

function NewRule() {
  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <h1 className="text-2xl font-semibold">New rule</h1>
      <RuleEditor />
    </div>
  );
}
