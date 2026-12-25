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

import { DownloadExportButton } from "@/components/exporter-editor";
import { Term } from "@/components/help";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/exporters/")({
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(orpc.exporters.list.queryOptions({ input: {} })),
  component: ExportersIndex,
});

function ExportersIndex() {
  const { data: exporters } = useSuspenseQuery(orpc.exporters.list.queryOptions({ input: {} }));

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Exports</h1>
        <Link to="/exporters/new" className={buttonVariants()}>
          <Plus /> New export
        </Link>
      </div>
      <p className="text-muted-foreground text-sm">
        An export renders a type as a file another app can import (CSV or JSON), through a{" "}
        <Term id="mapping">mapping</Term> per record. To back up a whole workspace, use{" "}
        <Link to="/settings/export" className="underline">
          Backup
        </Link>
        .
      </p>
      {exporters.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No exports yet</EmptyTitle>
            <EmptyDescription>
              <Link to="/exporters/new">Start from a template</Link> such as "All fields" or another
              app's import CSV.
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
                <TableHead>Format</TableHead>
                <TableHead>Filter</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {exporters.map((x) => (
                <TableRow key={x.id}>
                  <TableCell className="font-medium">
                    <Link
                      to="/exporters/$exporterId"
                      params={{ exporterId: x.id }}
                      className="hover:underline"
                    >
                      {x.name}
                    </Link>
                  </TableCell>
                  <TableCell>
                    {x.typeName ?? <span className="text-muted-foreground">Deleted type</span>}
                  </TableCell>
                  <TableCell className="uppercase">{x.format}</TableCell>
                  <TableCell className="max-w-64 truncate">
                    {x.filter ? (
                      <code className="text-xs">{x.filter}</code>
                    ) : (
                      <span className="text-muted-foreground">All records</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <DownloadExportButton exporterId={x.id} variant="outline" />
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
