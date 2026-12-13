import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";

import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/")({
  component: Home,
});

function Home() {
  const health = useQuery(orpc.system.health.queryOptions());
  const ok = health.data?.ok;

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-4 p-4">
      <h1 className="text-2xl font-semibold">scrapbook</h1>
      <p className="text-muted-foreground text-sm">
        Self-hosted data and integration hub. <Link to="/dashboard">Open the dashboard</Link> or
        read the <a href="/api/v1/docs">API reference</a>.
      </p>
      <div className="flex items-center gap-2 text-sm">
        <span className={`h-2 w-2 rounded-full ${ok ? "bg-green-500" : "bg-red-500"}`} />
        {health.isLoading ? "Checking…" : ok ? "API, database and jobs up" : "Degraded"}
      </div>
    </div>
  );
}
