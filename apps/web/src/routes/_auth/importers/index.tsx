import { buttonVariants } from "@scrapbook/ui/components/button";
import { Badge } from "@scrapbook/ui/components/badge";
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

import { Term } from "@/components/help";
import { TransferStatusBadge } from "@/components/import-runs";
import { POLL_MS } from "@/lib/integrations";
import { importFormatLabel, importRunSummary, isTransferPending } from "@/lib/transfer";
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
        <h1 className="text-2xl font-semibold">Imports</h1>
        <Link to="/importers/new" className={buttonVariants()}>
          <Plus /> New import
        </Link>
      </div>
      <p className="text-muted-foreground text-sm">
        An import turns another app's CSV or JSON export, or an API that returns JSON, into records
        of a type, through a <Term id="mapping">mapping</Term>. With a match field, running it again
        on a newer export updates instead of duplicating. API imports can run hourly or daily.
        Imported records don't fire triggers.
      </p>
      {importers.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No imports yet</EmptyTitle>
            <EmptyDescription>
              <Link to="/importers/new">Upload a file or fetch an API</Link> to get a suggested
              mapping from its columns.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Source</TableHead>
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
                    <span className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline">{importFormatLabel(i.format)}</Badge>
                      {i.format === "api" && (
                        <span
                          className={
                            i.schedule === "off" ? "text-muted-foreground text-xs" : "text-xs"
                          }
                        >
                          {i.schedule === "off" ? "manual" : i.schedule}
                        </span>
                      )}
                    </span>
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
                        {i.lastRun.status === "failed" && i.lastRun.error ? (
                          <span
                            className="text-destructive max-w-64 truncate text-xs"
                            title={i.lastRun.error}
                          >
                            {i.lastRun.error}
                          </span>
                        ) : (
                          <span className="text-xs">{importRunSummary(i.lastRun)}</span>
                        )}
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
