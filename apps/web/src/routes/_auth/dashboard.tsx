import { Button } from "@scrapbook/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@scrapbook/ui/components/card";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/dashboard")({
  component: Dashboard,
});

function Dashboard() {
  const { me } = Route.useRouteContext();
  const [jobId, setJobId] = useState<string | null>(null);
  const ping = useMutation(
    orpc.system.ping.mutationOptions({ onSuccess: (r) => setJobId(r.jobId) }),
  );
  const job = useQuery({
    ...orpc.system.job.queryOptions({ input: { id: jobId ?? "" } }),
    enabled: !!jobId,
    refetchInterval: (q) => (q.state.data?.state === "completed" ? false : 1000),
  });
  const health = useQuery(orpc.system.health.queryOptions({ refetchInterval: 15_000 }));
  const types = useQuery(orpc.types.list.queryOptions());
  const current = me.workspaces.find((w) => w.id === me.currentWorkspaceId);

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-4 p-4">
      <h1 className="text-2xl font-semibold">Hi {me.user.name}</h1>
      <Card>
        <CardHeader>
          <CardTitle>Workspace</CardTitle>
        </CardHeader>
        <CardContent className="text-sm">
          {current?.name}{" "}
          <span className="text-muted-foreground">
            ({me.workspaces.length} workspace{me.workspaces.length === 1 ? "" : "s"})
          </span>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>
            <Link to="/types">Types</Link>
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-1 text-sm">
          {types.data?.length === 0 && (
            <span className="text-muted-foreground">
              None yet. <Link to="/types/new">Create a type</Link>.
            </span>
          )}
          {types.data?.map((t) => (
            <Link key={t.id} to="/types/$typeId" params={{ typeId: t.id }} className="flex gap-2">
              <span>
                {t.icon} {t.name}
              </span>
              <span className="text-muted-foreground">
                {t.recordCount} records
                {t.invalidCount > 0 ? ` · ${t.invalidCount} need fixing` : ""}
              </span>
            </Link>
          ))}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Jobs</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm">
          <div>
            Runner: {health.data?.jobs.running ? "running" : "stopped"} · last heartbeat:{" "}
            {health.data?.jobs.lastHeartbeatAt
              ? new Date(health.data.jobs.lastHeartbeatAt).toLocaleTimeString()
              : "none yet"}
          </div>
          <div className="flex items-center gap-3">
            <Button
              size="sm"
              onClick={() => ping.mutate({ message: "hello" })}
              disabled={ping.isPending}
            >
              Send ping job
            </Button>
            {job.data && (
              <span>
                {job.data.state}
                {job.data.output ? ` → ${JSON.stringify(job.data.output)}` : ""}
              </span>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
