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
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Plus } from "lucide-react";

import { TransferStatusBadge } from "@/components/import-runs";
import { POLL_MS } from "@/lib/integrations";
import { importRunSummary, isTransferPending } from "@/lib/transfer";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/importers/")({
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(orpc.importers.list.queryOptions({ input: {} })),
  component: ImportersIndex,
});

function ImportersIndex() {
  const { data: importers } = useSuspenseQuery({
    ...orpc.importers.list.queryOptions({ input: {} }),
    refetchInterval: (q) =>
      q.state.data?.some((i) => i.lastRun && isTransferPending(i.lastRun.status)) ? POLL_MS : false,
  });

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Importers</h1>
        <Link to="/importers/new" className={buttonVariants()}>
          <Plus /> New importer
        </Link>
      </div>
      <p className="text-muted-foreground text-sm">
        An importer turns another app's CSV export into records of a type, through a JSONata
        mapping. With a match field, running it again on a newer export updates instead of
        duplicating. Imports don't fire triggers.
      </p>
      {importers.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No importers yet</EmptyTitle>
            <EmptyDescription>
              <Link to="/importers/new">Upload a CSV</Link> to get a suggested mapping from its
              columns.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Match field</TableHead>
                <TableHead>Last run</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {importers.map((i) => (
                <TableRow key={i.id}>
                  <TableCell className="font-medium">
                    <Link
                      to="/importers/$importerId"
                      params={{ importerId: i.id }}
                      className="hover:underline"
                    >
                      {i.name}
                    </Link>
                  </TableCell>
                  <TableCell>
                    {i.typeName ?? <span className="text-muted-foreground">Deleted type</span>}
                  </TableCell>
                  <TableCell>
                    {i.matchField ? (
                      <code className="text-xs">{i.matchField}</code>
                    ) : (
                      <span className="text-muted-foreground">None</span>
                    )}
                  </TableCell>
                  <TableCell>
                    {i.lastRun ? (
                      <span className="flex flex-wrap items-center gap-2">
                        <TransferStatusBadge status={i.lastRun.status} />
                        <span className="text-xs">{importRunSummary(i.lastRun)}</span>
                        <span className="text-muted-foreground text-xs">
                          {new Date(i.lastRun.createdAt).toLocaleString()}
                        </span>
                      </span>
                    ) : (
                      <span className="text-muted-foreground">Never</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
