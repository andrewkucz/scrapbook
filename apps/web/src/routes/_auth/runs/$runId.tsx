import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@scrapbook/ui/components/card";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { ExternalLink, RotateCcw } from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";

import { RunStatusBadge } from "@/components/integration-badges";
import { JsonBlock } from "@/components/json-block";
import { RunOriginLink, RunTarget } from "@/components/runs-table";
import { errorMessage } from "@/lib/errors";
import { POLL_MS, formatDuration, isPending, shortActionId } from "@/lib/integrations";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/runs/$runId")({
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(
      orpc.runs.get.queryOptions({ input: { id: params.runId } }),
    ),
  component: RunPage,
});

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "—");

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

function RunPage() {
  const { runId } = Route.useParams();
  const queryClient = useQueryClient();
  const { data: run } = useSuspenseQuery({
    ...orpc.runs.get.queryOptions({ input: { id: runId } }),
    refetchInterval: (q) => (q.state.data && isPending(q.state.data.status) ? POLL_MS : false),
  });

  const retry = useMutation({
    mutationFn: () => client.runs.retry({ id: runId }),
    onSuccess: async (saved) => {
      queryClient.setQueryData(orpc.runs.get.queryKey({ input: { id: runId } }), saved);
      toast.success("Queued again");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.runs.list.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.destinations.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.connectors.key() }),
      ]);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <div className="mx-auto grid w-full max-w-4xl content-start gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">Send</h1>
        <RunStatusBadge status={run.status} />
        <span className="text-muted-foreground text-sm">
          {run.destinationName ?? shortActionId(run.actionId)}
        </span>
        <span className="ml-auto flex gap-2">
          {run.ref?.url && (
            <a
              href={run.ref.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sm hover:underline"
            >
              Open the created item <ExternalLink className="size-3.5" />
            </a>
          )}
          {run.status === "failed" && (
            <Button onClick={() => retry.mutate()} disabled={retry.isPending}>
              <RotateCcw /> Retry
            </Button>
          )}
        </span>
      </div>

      {run.error && (
        <Alert variant="destructive">
          <AlertTitle>
            {run.status === "retrying" ? "Attempt failed; retrying" : "Failed"}
            {run.httpStatus !== null && ` (HTTP ${run.httpStatus})`}
          </AlertTitle>
          <AlertDescription className="whitespace-pre-line">{run.error}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardContent>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
            <Fact label="Destination">
              {run.destinationId ? (
                <Link
                  to="/destinations/$destinationId"
                  params={{ destinationId: run.destinationId }}
                  className="hover:underline"
                >
                  {run.destinationName ?? "Untitled"}
                </Link>
              ) : (
                <span className="text-muted-foreground">{run.destinationName ?? "Deleted"}</span>
              )}
            </Fact>
            <Fact label="Action">
              <code className="text-xs">{run.actionId}</code>
            </Fact>
            <Fact label="Sent">
              {run.trigger.kind === "record"
                ? "Record "
                : run.trigger.kind === "digest"
                  ? "Digest "
                  : "URL "}
              <RunTarget run={run} />
              {run.recordId && run.trigger.url && (
                <span className="text-muted-foreground"> ({run.trigger.url})</span>
              )}
            </Fact>
            {run.trigger.via && (
              <Fact label="Origin">
                <RunOriginLink run={run} />
              </Fact>
            )}
            <Fact label="Attempts">
              {run.attempts} of {run.maxAttempts}
            </Fact>
            {run.httpStatus !== null && <Fact label="HTTP status">{run.httpStatus}</Fact>}
            <Fact label="Created">{when(run.createdAt)}</Fact>
            <Fact label="Started">{when(run.startedAt)}</Fact>
            <Fact label="Finished">{when(run.finishedAt)}</Fact>
            <Fact label="Duration">{formatDuration(run.durationMs)}</Fact>
            {run.ref && (
              <Fact label="Created item">
                {run.ref.url ? (
                  <a
                    href={run.ref.url}
                    target="_blank"
                    rel="noreferrer"
                    className="hover:underline"
                  >
                    {run.ref.id}
                  </a>
                ) : (
                  <code className="text-xs">{run.ref.id}</code>
                )}
              </Fact>
            )}
            {run.jobId && (
              <Fact label="Job">
                <code className="text-muted-foreground text-xs">{run.jobId}</code>
              </Fact>
            )}
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Log</CardTitle>
        </CardHeader>
        <CardContent>
          {run.log.length === 0 ? (
            <p className="text-muted-foreground text-sm">Nothing logged yet.</p>
          ) : (
            <ol className="grid gap-1 border-l pl-3 text-sm">
              {run.log.map((entry, i) => (
                <li key={i} className="grid grid-cols-[auto_auto_1fr] items-baseline gap-x-3">
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {new Date(entry.at).toLocaleTimeString()}
                  </span>
                  <span className="text-muted-foreground text-xs">#{entry.attempt}</span>
                  <span className="break-words whitespace-pre-line">{entry.message}</span>
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Input</CardTitle>
          </CardHeader>
          <CardContent>
            <JsonBlock value={run.input} empty="Not mapped yet." />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Output</CardTitle>
          </CardHeader>
          <CardContent>
            <JsonBlock value={run.output} empty="No output." />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
