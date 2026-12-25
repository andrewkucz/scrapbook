import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { buttonVariants } from "@scrapbook/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { cn } from "@scrapbook/ui/lib/utils";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute, notFound } from "@tanstack/react-router";
import { ArrowLeft, Check, ExternalLink, TriangleAlert, X } from "lucide-react";

import { EvalMetricTiles, EvalStatusBadge } from "@/components/evals";
import { isNotFound } from "@/lib/errors";
import { formatConfidence } from "@/lib/inbox";
import {
  evalRouteLabel,
  formatRatio,
  isEvalActive,
  pollWhileEvalActive,
  sortPerRoute,
} from "@/lib/learning";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/decisions/evals/$evalId")({
  loader: async ({ context, params }) => {
    try {
      await Promise.all([
        context.queryClient.ensureQueryData(
          orpc.evals.get.queryOptions({ input: { id: params.evalId } }),
        ),
        context.queryClient.ensureQueryData(orpc.routes.list.queryOptions()),
      ]);
    } catch (e) {
      if (isNotFound(e)) throw notFound();
      throw e;
    }
  },
  notFoundComponent: () => (
    <p className="text-muted-foreground p-4 text-sm">
      This eval doesn't exist (any more). <Link to="/decisions/evals">All evals</Link>
    </p>
  ),
  component: EvalPage,
});

function EvalPage() {
  const { evalId } = Route.useParams();
  const { data: e } = useSuspenseQuery({
    ...orpc.evals.get.queryOptions({ input: { id: evalId } }),
    refetchInterval: (q) => pollWhileEvalActive(q.state.data ? [q.state.data] : undefined),
  });
  const routes = useQuery(orpc.routes.list.queryOptions());
  const routeById = new Map((routes.data ?? []).map((r) => [r.id, r]));

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <Link
        to="/decisions/evals"
        className={buttonVariants({
          variant: "ghost",
          size: "sm",
          className: "justify-self-start",
        })}
      >
        <ArrowLeft /> Accuracy tests
      </Link>

      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-mono text-xl font-semibold break-all">{e.model}</h1>
          <EvalStatusBadge status={e.status} />
        </div>
        <p className="text-muted-foreground text-xs">
          Started {new Date(e.createdAt).toLocaleString()}
          {e.finishedAt && <>, finished {new Date(e.finishedAt).toLocaleString()}</>}. Auto-apply
          threshold {formatConfidence(e.threshold)}.
          {isEvalActive(e.status) && " Updating as cases finish…"}
        </p>
      </div>

      {e.status === "failed" && (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertTitle>The test stopped</AlertTitle>
          {e.error && (
            <AlertDescription className="break-words whitespace-pre-line">
              {e.error}
            </AlertDescription>
          )}
        </Alert>
      )}

      <EvalMetricTiles e={e} />

      <Card>
        <CardHeader>
          <CardTitle>By category</CardTitle>
          <CardDescription>
            How often the model found each category you chose. Low accuracy on one category usually
            means its description or examples need work.
          </CardDescription>
        </CardHeader>
        <CardContent className="px-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Category</TableHead>
                <TableHead className="text-right">Cases</TableHead>
                <TableHead className="text-right">Correct</TableHead>
                <TableHead className="text-right">Accuracy</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {e.perRoute.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="text-muted-foreground text-center">
                    {isEvalActive(e.status) ? "Waiting for the first cases…" : "No cases."}
                  </TableCell>
                </TableRow>
              ) : (
                sortPerRoute(e.perRoute).map((r) => (
                  <TableRow key={r.routeId}>
                    <TableCell className="max-w-80 truncate">{r.path.join(" › ")}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.total}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.correct}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatRatio({ num: r.correct, den: r.total })}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Cases</CardTitle>
          <CardDescription>
            Each replayed decision: what you chose and what the model picked.
          </CardDescription>
        </CardHeader>
        <CardContent className="px-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Item</TableHead>
                <TableHead>You chose</TableHead>
                <TableHead>Model picked</TableHead>
                <TableHead className="text-right">Confidence</TableHead>
                <TableHead className="w-10 text-center">
                  <span className="sr-only">Correct</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {e.cases.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="text-muted-foreground text-center">
                    {isEvalActive(e.status) ? "Waiting for the first cases…" : "No cases."}
                  </TableCell>
                </TableRow>
              ) : (
                e.cases.map((c) => (
                  <TableRow key={c.decisionId}>
                    <TableCell className="max-w-80">
                      <span className="grid min-w-0">
                        <span className="truncate" title={c.title ?? c.url ?? undefined}>
                          {c.title ?? c.url ?? "Untitled"}
                        </span>
                        {c.url && c.title && (
                          <a
                            href={c.url}
                            target="_blank"
                            rel="noreferrer"
                            className="text-muted-foreground flex min-w-0 items-center gap-1 text-xs hover:underline"
                            title={c.url}
                          >
                            <ExternalLink className="size-3 shrink-0" />
                            <span className="truncate">{c.url}</span>
                          </a>
                        )}
                        {c.error && (
                          <span className="text-destructive text-xs whitespace-normal">
                            {c.error}
                          </span>
                        )}
                      </span>
                    </TableCell>
                    <TableCell className="max-w-56 truncate">
                      {evalRouteLabel(c.expectedRouteId, routeById)}
                    </TableCell>
                    <TableCell
                      className={cn("max-w-56 truncate", !c.correct && "text-muted-foreground")}
                    >
                      {evalRouteLabel(c.predictedRouteId, routeById)}
                    </TableCell>
                    <TableCell
                      className={cn(
                        "text-right tabular-nums",
                        (c.confidence ?? -1) >= e.threshold && "font-medium",
                      )}
                      title={
                        (c.confidence ?? -1) >= e.threshold
                          ? "Would have been auto-applied"
                          : undefined
                      }
                    >
                      {formatConfidence(c.confidence)}
                    </TableCell>
                    <TableCell className="text-center">
                      {c.correct ? (
                        <Check className="inline size-4 text-emerald-600" aria-label="Correct" />
                      ) : (
                        <X className="text-destructive inline size-4" aria-label="Wrong" />
                      )}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
