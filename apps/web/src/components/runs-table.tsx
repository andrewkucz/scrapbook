import type { Run } from "@scrapbook/contract";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { Link, useNavigate } from "@tanstack/react-router";

import { runOrigin } from "@/lib/automation";
import { formatDuration } from "@/lib/integrations";

import { RunStatusBadge } from "./integration-badges";

type Column = "destination" | "target";

/** The job log as a table. Rows open the run; the target links to its record. */
export function RunsTable({
  runs,
  hide = [],
  empty = "No sends yet.",
}: {
  runs: Run[] | undefined;
  hide?: Column[];
  empty?: string;
}) {
  const navigate = useNavigate();
  const show = (c: Column) => !hide.includes(c);
  const cols = 5 + Number(show("destination")) + Number(show("target"));
  const stop = (e: React.MouseEvent) => e.stopPropagation();

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Status</TableHead>
          {show("destination") && <TableHead>Destination</TableHead>}
          {show("target") && <TableHead>Target</TableHead>}
          <TableHead title="What started the send besides a person">Via</TableHead>
          <TableHead className="text-right">Attempts</TableHead>
          <TableHead>Created</TableHead>
          <TableHead className="text-right">Duration</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {runs?.map((run) => (
          <TableRow
            key={run.id}
            className="cursor-pointer"
            onClick={() => void navigate({ to: "/runs/$runId", params: { runId: run.id } })}
          >
            <TableCell>
              <Link to="/runs/$runId" params={{ runId: run.id }} onClick={stop}>
                <RunStatusBadge status={run.status} />
              </Link>
            </TableCell>
            {show("destination") && (
              <TableCell className="max-w-48 truncate">
                {run.destinationId ? (
                  <Link
                    to="/destinations/$destinationId"
                    params={{ destinationId: run.destinationId }}
                    onClick={stop}
                    className="hover:underline"
                  >
                    {run.destinationName ?? "Untitled"}
                  </Link>
                ) : (
                  <span className="text-muted-foreground">{run.destinationName ?? "Deleted"}</span>
                )}
              </TableCell>
            )}
            {show("target") && (
              <TableCell className="max-w-72 truncate">
                <RunTarget run={run} onClick={stop} />
              </TableCell>
            )}
            <TableCell className="max-w-48 truncate">
              <RunOriginLink run={run} onClick={stop} empty="—" />
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {run.attempts}/{run.maxAttempts}
            </TableCell>
            <TableCell className="text-muted-foreground" title={run.createdAt}>
              {new Date(run.createdAt).toLocaleString()}
            </TableCell>
            <TableCell className="text-muted-foreground text-right tabular-nums">
              {formatDuration(run.durationMs)}
            </TableCell>
          </TableRow>
        ))}
        {runs?.length === 0 && (
          <TableRow>
            <TableCell colSpan={cols} className="text-muted-foreground py-6 text-center">
              {empty}
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  );
}

/**
 * "via inbox: <route>" linking to the inbox item, "via trigger: <name>" linking to the
 * trigger, or "Digest: <name>" linking to the digest; `empty` for runs a person (or an API
 * call) started.
 */
export function RunOriginLink({
  run,
  onClick,
  empty = null,
}: {
  run: Run;
  onClick?: (e: React.MouseEvent) => void;
  empty?: React.ReactNode;
}) {
  const origin = runOrigin(run.trigger);
  if (!origin) return <span className="text-muted-foreground">{empty}</span>;
  switch (origin.kind) {
    case "inbox":
      return (
        <Link to={origin.to} params={origin.params} onClick={onClick} className="hover:underline">
          {origin.label}
        </Link>
      );
    case "digest":
      return (
        <Link to={origin.to} params={origin.params} onClick={onClick} className="hover:underline">
          {origin.label}
        </Link>
      );
    default:
      return (
        <Link to={origin.to} params={origin.params} onClick={onClick} className="hover:underline">
          {origin.label}
        </Link>
      );
  }
}

/** The record a run was about (linked), the URL it was sent with, or the digest it sent. */
export function RunTarget({ run, onClick }: { run: Run; onClick?: (e: React.MouseEvent) => void }) {
  if (run.trigger.kind === "digest") {
    return <span className="text-muted-foreground">{run.trigger.via?.name ?? "a digest"}</span>;
  }
  if (run.recordId) {
    return (
      <Link
        to="/records/$recordId"
        params={{ recordId: run.recordId }}
        onClick={onClick}
        className="hover:underline"
      >
        {run.recordTitle ?? "Untitled record"}
      </Link>
    );
  }
  if (run.trigger.url) {
    return (
      <a
        href={run.trigger.url}
        target="_blank"
        rel="noreferrer"
        onClick={onClick}
        className="text-muted-foreground hover:underline"
      >
        {run.trigger.url}
      </a>
    );
  }
  return <span className="text-muted-foreground">—</span>;
}
