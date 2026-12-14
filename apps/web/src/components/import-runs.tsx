import type { ImportRun } from "@scrapbook/contract";
import { Badge } from "@scrapbook/ui/components/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { LoaderCircle } from "lucide-react";

import { formatDuration } from "@/lib/integrations";
import { isTransferPending, transferStatusTone } from "@/lib/transfer";

/** queued / running / done / failed, for import runs and workspace exports. */
export function TransferStatusBadge({ status }: { status: string }) {
  return (
    <Badge variant={transferStatusTone(status)}>
      {isTransferPending(status) && <LoaderCircle className="animate-spin" />}
      {status}
    </Badge>
  );
}

const COUNTS = [
  ["created", "Created"],
  ["updated", "Updated"],
  ["unchanged", "Unchanged"],
  ["failed", "Failed"],
  ["invalid", "Need fixing"],
] as const;

/**
 * An importer's runs, newest first, with counts and the first errors by row. The source is the
 * file's name, or the URL an API importer fetched; a run that failed outright (e.g. a fetch
 * that got a 401) shows its error under the row.
 */
export function ImportRunsTable({ runs }: { runs: ImportRun[] }) {
  if (runs.length === 0) {
    return <p className="text-muted-foreground p-3 text-sm">No runs yet.</p>;
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Status</TableHead>
          <TableHead>Source</TableHead>
          <TableHead className="text-right">Rows</TableHead>
          {COUNTS.map(([key, label]) => (
            <TableHead key={key} className="text-right">
              {label}
            </TableHead>
          ))}
          <TableHead>Started</TableHead>
          <TableHead className="text-right">Duration</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {runs.map((run) => (
          <RunRow key={run.id} run={run} />
        ))}
      </TableBody>
    </Table>
  );
}

function RunRow({ run }: { run: ImportRun }) {
  // Clamped: a run that fails before it starts can be stamped by two clocks (app and database).
  const duration = run.finishedAt
    ? Math.max(0, new Date(run.finishedAt).getTime() - new Date(run.createdAt).getTime())
    : null;
  const problems = run.error || run.errors.length > 0;
  return (
    <>
      <TableRow className={problems ? "border-b-0" : undefined}>
        <TableCell>
          <TransferStatusBadge status={run.status} />
        </TableCell>
        <TableCell className="max-w-72 truncate" title={run.filename ?? undefined}>
          {run.filename ?? <span className="text-muted-foreground">—</span>}
        </TableCell>
        <TableCell className="text-right tabular-nums">{run.total}</TableCell>
        {COUNTS.map(([key]) => (
          <TableCell
            key={key}
            className={`text-right tabular-nums ${
              run[key] === 0
                ? "text-muted-foreground"
                : key === "failed"
                  ? "text-destructive"
                  : key === "invalid"
                    ? "text-amber-600 dark:text-amber-500"
                    : ""
            }`}
          >
            {run[key]}
          </TableCell>
        ))}
        <TableCell className="text-muted-foreground text-xs whitespace-nowrap">
          {new Date(run.createdAt).toLocaleString()}
        </TableCell>
        <TableCell className="text-right text-xs">{formatDuration(duration)}</TableCell>
      </TableRow>
      {problems && (
        <TableRow>
          <TableCell colSpan={COUNTS.length + 5} className="pt-0 whitespace-normal">
            <div className="grid gap-0.5 text-xs">
              {run.error && (
                <p className="text-destructive break-words whitespace-pre-line">{run.error}</p>
              )}
              {run.errors.map((e, i) => (
                <p key={i}>
                  <span className="text-muted-foreground tabular-nums">Row {e.row}: </span>
                  <span className="text-destructive">{e.message}</span>
                </p>
              ))}
            </div>
          </TableCell>
        </TableRow>
      )}
    </>
  );
}
