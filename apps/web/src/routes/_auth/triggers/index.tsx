import { buttonVariants } from "@scrapbook/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@scrapbook/ui/components/empty";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Plus } from "lucide-react";

import { TriggersTable } from "@/components/triggers-table";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/triggers/")({
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(orpc.triggers.list.queryOptions({ input: {} })),
  component: TriggersPage,
});

function TriggersPage() {
  const { data: triggers } = useSuspenseQuery(orpc.triggers.list.queryOptions({ input: {} }));

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Triggers</h1>
        <Link to="/triggers/new" search={{}} className={buttonVariants()}>
          <Plus /> New trigger
        </Link>
      </div>
      <p className="text-muted-foreground text-sm">
        A trigger sends a record to a <Link to="/destinations">destination</Link> when it reaches a
        state: when its condition becomes true on create or after an edit. Records created from the
        inbox count too. Each send is a run in the <Link to="/runs">job log</Link>.
      </p>

      {triggers.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No triggers yet</EmptyTitle>
            <EmptyDescription>
              For example: when a record's status becomes "done", post it to an n8n webhook.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="flex-row justify-center">
            <Link to="/triggers/new" search={{}} className={buttonVariants()}>
              New trigger
            </Link>
            <Link
              to="/connectors/new"
              search={{ kind: "webhook" }}
              className={buttonVariants({ variant: "outline" })}
            >
              Add a webhook
            </Link>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="border">
          <TriggersTable triggers={triggers} />
        </div>
      )}
    </div>
  );
}
