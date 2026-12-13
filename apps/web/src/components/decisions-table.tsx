import type { Decision } from "@scrapbook/contract";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { Link } from "@tanstack/react-router";

import { formatConfidence } from "@/lib/inbox";

import { DecidedByBadge } from "./inbox-badges";

type Column = "item";

/** The classifier's decision log: who decided, from which candidates, and what was chosen. */
export function DecisionsTable({
  decisions,
  hide = [],
  empty = "No decisions yet.",
}: {
  decisions: Decision[] | undefined;
  hide?: Column[];
  empty?: string;
}) {
  const showItem = !hide.includes("item");
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Time</TableHead>
          {showItem && <TableHead>Item</TableHead>}
          <TableHead>Decided by</TableHead>
          <TableHead>Candidates</TableHead>
          <TableHead>Suggestion</TableHead>
          <TableHead>Final</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {decisions?.map((d) => (
          <TableRow key={d.id}>
            <TableCell className="text-muted-foreground" title={d.createdAt}>
              {new Date(d.createdAt).toLocaleString()}
            </TableCell>
            {showItem && (
              <TableCell className="max-w-64 truncate">
                {d.inboxItemId ? (
                  <Link
                    to="/inbox/$itemId"
                    params={{ itemId: d.inboxItemId }}
                    className="hover:underline"
                    title={d.url ?? undefined}
                  >
                    {d.url ?? d.signals.title ?? "Item"}
                  </Link>
                ) : (
                  <span className="text-muted-foreground" title={d.url ?? undefined}>
                    {d.url ?? "Deleted item"}
                  </span>
                )}
              </TableCell>
            )}
            <TableCell>
              <span className="flex flex-col items-start gap-0.5">
                <DecidedByBadge by={d.decidedBy} />
                {d.ruleName && (
                  <span className="text-muted-foreground max-w-40 truncate text-xs">
                    {d.ruleName}
                  </span>
                )}
              </span>
            </TableCell>
            <TableCell className="max-w-56 whitespace-normal">
              {d.candidates.length > 0 ? (
                <span className="text-muted-foreground text-xs">
                  {d.candidates.map((c) => c.label).join(", ")}
                </span>
              ) : (
                <span className="text-muted-foreground">—</span>
              )}
            </TableCell>
            <TableCell className="max-w-56 whitespace-normal">
              {d.suggestion?.routeLabel ? (
                <span className="grid gap-0.5" title={d.suggestion.reason ?? undefined}>
                  <span>
                    {d.suggestion.routeLabel}{" "}
                    <span className="text-muted-foreground tabular-nums">
                      {formatConfidence(d.suggestion.confidence)}
                    </span>
                  </span>
                  {d.model && <code className="text-muted-foreground text-xs">{d.model}</code>}
                </span>
              ) : (
                <span className="text-muted-foreground">—</span>
              )}
            </TableCell>
            <TableCell className="font-medium">{d.finalLabel ?? "—"}</TableCell>
          </TableRow>
        ))}
        {decisions?.length === 0 && (
          <TableRow>
            <TableCell
              colSpan={showItem ? 6 : 5}
              className="text-muted-foreground py-6 text-center"
            >
              {empty}
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  );
}
