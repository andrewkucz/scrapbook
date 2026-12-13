import type { Route as InboxRoute, Rule } from "@scrapbook/contract";
import { Badge } from "@scrapbook/ui/components/badge";
import { Button, buttonVariants } from "@scrapbook/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@scrapbook/ui/components/empty";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { CornerDownRight, Database, FolderTree, Plus, Send } from "lucide-react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { buildRouteTree, flattenRouteTree, formatConfidence } from "@/lib/inbox";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/routes/")({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(orpc.routes.list.queryOptions()),
      context.queryClient.ensureQueryData(orpc.rules.list.queryOptions()),
    ]),
  component: RoutesPage,
});

/** How many rules route to or narrow to each route. */
function ruleCounts(rules: Rule[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const r of rules) {
    const ids = r.outcome.kind === "route" ? [r.outcome.routeId] : r.outcome.routeIds;
    for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

function RoutesPage() {
  const queryClient = useQueryClient();
  const { data: routes } = useSuspenseQuery(orpc.routes.list.queryOptions());
  const rules = useQuery(orpc.rules.list.queryOptions());
  const counts = ruleCounts(rules.data ?? []);
  const rows = flattenRouteTree(buildRouteTree(routes));

  const starter = useMutation({
    mutationFn: () => client.routes.addStarter(),
    onSuccess: async (r) => {
      toast.success(`Added ${r.routes} routes and ${r.rules} rules`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.routes.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.rules.key() }),
      ]);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <div className="mx-auto grid w-full max-w-5xl content-start gap-4 p-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Routes</h1>
        <Link to="/routes/new" className={buttonVariants()}>
          <Plus /> New route
        </Link>
      </div>
      <p className="text-muted-foreground text-sm">
        Routes are where inbox items can go: the classifier's label set. Each one creates a record
        of a type and/or sends to a destination. Group them (Group › Route); the classifier always
        ends on a leaf. <Link to="/rules">Rules</Link> pick or narrow routes first; the LLM, when
        on, chooses among what's left using the descriptions and examples.
      </p>

      {routes.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <FolderTree className="text-muted-foreground size-6" />
            <EmptyTitle>No routes yet</EmptyTitle>
            <EmptyDescription>
              Start from the starter set (routes plus host rules), then set their targets. Or add
              your own.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="flex-row justify-center">
            <Button disabled={starter.isPending} onClick={() => starter.mutate()}>
              Add starter routes
            </Button>
            <Link to="/routes/new" className={buttonVariants({ variant: "outline" })}>
              New route
            </Link>
          </EmptyContent>
        </Empty>
      ) : (
        <ul className="divide-y border">
          {rows.map(({ route, depth }) => (
            <RouteRow
              key={route.id}
              route={route}
              depth={depth}
              rules={counts.get(route.id) ?? 0}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function RouteRow({ route, depth, rules }: { route: InboxRoute; depth: number; rules: number }) {
  return (
    <li
      className="flex items-start gap-3 py-2.5 pr-3 text-sm"
      style={{ paddingLeft: `${0.75 + depth * 1.5}rem` }}
    >
      {depth > 0 && <CornerDownRight className="text-muted-foreground mt-0.5 size-4 shrink-0" />}
      <div className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex flex-wrap items-center gap-2">
          <Link
            to="/routes/$routeId"
            params={{ routeId: route.id }}
            className="font-medium hover:underline"
          >
            {route.label}
          </Link>
          {route.isGroup ? <Badge variant="secondary">group</Badge> : <RouteTarget route={route} />}
          {route.autoApplyThreshold !== null && (
            <Badge variant="outline" title="Auto-apply threshold for LLM picks">
              ≥ {formatConfidence(route.autoApplyThreshold)}
            </Badge>
          )}
          {rules > 0 && (
            <Link to="/rules" className="text-muted-foreground text-xs hover:underline">
              {rules} {rules === 1 ? "rule" : "rules"}
            </Link>
          )}
        </span>
        {route.description && (
          <span className="text-muted-foreground truncate text-xs" title={route.description}>
            {route.description}
          </span>
        )}
        {route.examples.length > 0 && (
          <span className="text-muted-foreground truncate font-mono text-xs">
            {route.examples.slice(0, 3).join(" · ")}
            {route.examples.length > 3 ? ` · +${route.examples.length - 3}` : ""}
          </span>
        )}
      </div>
      <Link
        to="/routes/new"
        search={{ parentId: route.id }}
        className={buttonVariants({ variant: "ghost", size: "xs" })}
        title={`Add a route under ${route.label}`}
      >
        <Plus /> Child
      </Link>
    </li>
  );
}

/** "→ Type", "→ Destination", or "untyped record". */
function RouteTarget({ route }: { route: InboxRoute }) {
  if (!route.typeId && !route.destinationId) {
    return (
      <span className="text-muted-foreground text-xs" title="No target: saves an untyped record">
        untyped record
      </span>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-xs">
      {route.typeId && (
        <Link
          to="/types/$typeId"
          params={{ typeId: route.typeId }}
          className="flex items-center gap-1 hover:underline"
          title="Creates a record of this type"
        >
          <Database className="text-muted-foreground size-3" />
          {route.typeName ?? "Type"}
        </Link>
      )}
      {route.destinationId && (
        <Link
          to="/destinations/$destinationId"
          params={{ destinationId: route.destinationId }}
          className="flex items-center gap-1 hover:underline"
          title="Sends to this destination"
        >
          <Send className="text-muted-foreground size-3" />
          {route.destinationName ?? "Destination"}
        </Link>
      )}
    </span>
  );
}
