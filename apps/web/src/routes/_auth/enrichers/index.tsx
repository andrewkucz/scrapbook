import { Badge } from "@scrapbook/ui/components/badge";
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

import { autoModeLabel } from "@/lib/auto-enrichment";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/enrichers/")({
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(orpc.enrichers.list.queryOptions({ input: {} })),
  component: EnrichersIndex,
});

function EnrichersIndex() {
  const { data: enrichers } = useSuspenseQuery(orpc.enrichers.list.queryOptions({ input: {} }));
  const accounts = useQuery(orpc.accounts.list.queryOptions({ input: {} }));
  const accountLabel = new Map((accounts.data ?? []).map((a) => [a.id, a.label]));

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Enrichers</h1>
        <Link to="/enrichers/new" className={buttonVariants()}>
          <Plus /> New enricher
        </Link>
      </div>
      <p className="text-muted-foreground text-sm">
        An enricher fills a record's fields from an outside source: an HTTP API searched by a query,
        or a ScrapeLoom definition run on the record's URL. On a record, <b>Enrich</b> searches and
        shows each change for review before anything is written. An enricher set to run on capture
        fills new captures by itself.
      </p>
      {enrichers.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No enrichers yet</EmptyTitle>
            <EmptyDescription>
              <Link to="/enrichers/new">Start from a preset</Link> or configure any JSON API.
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
                <TableHead>Source</TableHead>
                <TableHead>Stores the pick in</TableHead>
                <TableHead>Account</TableHead>
                <TableHead>On capture</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {enrichers.map((e) => (
                <TableRow key={e.id}>
                  <TableCell className="font-medium">
                    <Link
                      to="/enrichers/$enricherId"
                      params={{ enricherId: e.id }}
                      className="hover:underline"
                    >
                      {e.name}
                    </Link>
                  </TableCell>
                  <TableCell>
                    {e.typeName ?? <span className="text-muted-foreground">Deleted type</span>}
                  </TableCell>
                  <TableCell>
                    <span className="flex items-center gap-2">
                      <code className="text-xs">{e.provider}</code>
                      <Badge variant="secondary">{e.kind}</Badge>
                    </span>
                  </TableCell>
                  <TableCell>
                    {e.refField ? (
                      <code className="text-xs">{e.refField}</code>
                    ) : (
                      <span className="text-muted-foreground">Nowhere</span>
                    )}
                  </TableCell>
                  <TableCell>
                    {e.accountId ? (
                      (accountLabel.get(e.accountId) ?? "…")
                    ) : (
                      <span className="text-muted-foreground">None</span>
                    )}
                  </TableCell>
                  <TableCell>
                    {e.auto === "off" ? (
                      <span className="text-muted-foreground">Off</span>
                    ) : (
                      <Badge variant="outline">{autoModeLabel(e.auto)}</Badge>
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
