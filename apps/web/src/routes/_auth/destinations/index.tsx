import { buttonVariants } from "@scrapbook/ui/components/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@scrapbook/ui/components/empty";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Plus } from "lucide-react";

import { Term } from "@/components/help";
import { EffectBadge, RunStatusBadge } from "@/components/integration-badges";
import { SendUrlDialogButton } from "@/components/send-to-destination";
import { pollWhilePending, shortActionId } from "@/lib/integrations";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/destinations/")({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(orpc.destinations.list.queryOptions({ input: {} })),
      context.queryClient.ensureQueryData(orpc.types.list.queryOptions()),
    ]),
  component: DestinationsIndex,
});

function DestinationsIndex() {
  const { data: destinations } = useSuspenseQuery({
    ...orpc.destinations.list.queryOptions({ input: {} }),
    // Keeps "last run" current after a send.
    refetchInterval: (q) => pollWhilePending(q.state.data?.flatMap((d) => d.lastRun ?? [])),
  });
  const types = useQuery(orpc.types.list.queryOptions());
  const typeById = new Map((types.data ?? []).map((t) => [t.id, t]));

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Destinations</h1>
        <Link to="/destinations/new" className={buttonVariants()}>
          <Plus /> New destination
        </Link>
      </div>
      <p className="text-muted-foreground text-sm">
        A destination sends a record or URL to an <Term id="app">app</Term>'s action, using an
        account and a <Term id="mapping">mapping</Term>.
      </p>
      {destinations.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No destinations yet</EmptyTitle>
            <EmptyDescription>
              Pick an action from an <Link to="/connectors">app</Link> and map records or URLs to
              its input.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>Account</TableHead>
                <TableHead>Offered on</TableHead>
                <TableHead>Last send</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {destinations.map((d) => {
                const type = d.typeId ? typeById.get(d.typeId) : undefined;
                return (
                  <TableRow key={d.id}>
                    <TableCell className="font-medium">
                      <Link
                        to="/destinations/$destinationId"
                        params={{ destinationId: d.id }}
                        className="hover:underline"
                      >
                        {d.name}
                      </Link>
                    </TableCell>
                    <TableCell className="max-w-72">
                      {d.action ? (
                        <span className="flex items-center gap-2">
                          <span className="truncate" title={d.actionId}>
                            {d.action.title}
                          </span>
                          <EffectBadge effect={d.action.effect} />
                        </span>
                      ) : (
                        <span className="text-destructive" title={d.actionId}>
                          Missing: {shortActionId(d.actionId)}
                        </span>
                      )}
                      <span className="text-muted-foreground block text-xs">
                        <code>{d.provider}</code>
                      </span>
                    </TableCell>
                    <TableCell>
                      {d.accountLabel ?? <span className="text-muted-foreground">None</span>}
                    </TableCell>
                    <TableCell>
                      {d.typeId ? (
                        type ? (
                          `${type.icon ?? ""} ${type.name}`
                        ) : (
                          "…"
                        )
                      ) : (
                        <span className="text-muted-foreground">Any type</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {d.lastRun ? (
                        <Link
                          to="/runs/$runId"
                          params={{ runId: d.lastRun.id }}
                          className="flex items-center gap-2"
                        >
                          <RunStatusBadge status={d.lastRun.status} />
                          <span className="text-muted-foreground text-xs">
                            {new Date(d.lastRun.createdAt).toLocaleString()}
                          </span>
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">Never</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {d.action && <SendUrlDialogButton destination={d} />}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
