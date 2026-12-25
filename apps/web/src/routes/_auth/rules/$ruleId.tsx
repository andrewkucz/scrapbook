import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute, notFound } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { DeleteButton } from "@/components/confirm-dialog";
import { RuleEditor } from "@/components/rule-editor";
import { errorMessage } from "@/lib/errors";
import { orpc, client } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/rules/$ruleId")({
  loader: async ({ context, params }) => {
    const [rules] = await Promise.all([
      context.queryClient.ensureQueryData(orpc.rules.list.queryOptions()),
      context.queryClient.ensureQueryData(orpc.routes.list.queryOptions()),
    ]);
    if (!rules.some((r) => r.id === params.ruleId)) throw notFound();
  },
  notFoundComponent: () => (
    <p className="text-muted-foreground p-4 text-sm">
      This rule doesn't exist (any more). <Link to="/rules">All rules</Link>
    </p>
  ),
  component: EditRule,
});

function EditRule() {
  const { ruleId } = Route.useParams();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const { data: rules } = useSuspenseQuery(orpc.rules.list.queryOptions());
  const rule = rules.find((r) => r.id === ruleId);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const remove = useMutation({
    mutationFn: () => client.rules.delete({ id: ruleId }),
    onMutate: () => setDeleteError(null),
    onSuccess: async () => {
      toast.success(`Deleted ${rule?.name ?? "the rule"}`);
      await navigate({ to: "/rules" });
      await queryClient.invalidateQueries({ queryKey: orpc.rules.key() });
    },
    onError: (e) => setDeleteError(errorMessage(e)),
  });

  if (!rule) return null;
  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{rule.name}</h1>
        <span className="text-muted-foreground text-sm">
          {rule.hits} {rule.hits === 1 ? "hit" : "hits"} in the last 30 days
        </span>
        <span className="ml-auto">
          <DeleteButton
            title={`Delete ${rule.name}?`}
            pending={remove.isPending}
            onConfirm={() => remove.mutate()}
          >
            Items it already filed keep their category. Its decisions stay in the sorting history.
          </DeleteButton>
        </span>
      </div>
      {deleteError && (
        <Alert variant="destructive">
          <AlertTitle>Not deleted</AlertTitle>
          <AlertDescription>{deleteError}</AlertDescription>
        </Alert>
      )}
      <RuleEditor key={rule.id} rule={rule} />
    </div>
  );
}
