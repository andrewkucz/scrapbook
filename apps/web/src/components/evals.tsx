import type { ClassifierEval } from "@scrapbook/contract";
import { Badge } from "@scrapbook/ui/components/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { cn } from "@scrapbook/ui/lib/utils";
import { Link, useNavigate } from "@tanstack/react-router";
import { LoaderCircle } from "lucide-react";

import { formatAge, formatConfidence } from "@/lib/inbox";
import {
  type EvalMetrics,
  type EvalStatus,
  type Ratio,
  evalMetrics,
  formatFraction,
  formatRatio,
  isEvalActive,
} from "@/lib/learning";

/** The decision log and the classifier evals, as tabs. */
export function DecisionsTabs({ current }: { current: "log" | "evals" }) {
  const tab = (active: boolean) =>
    cn(
      "text-muted-foreground -mb-px border-b-2 border-transparent px-2.5 py-1.5 text-sm",
      active && "border-foreground text-foreground",
    );
  return (
    <nav className="flex items-center gap-1 border-b">
      <Link to="/decisions" className={tab(current === "log")}>
        Log
      </Link>
      <Link to="/decisions/evals" className={tab(current === "evals")}>
        Evals
      </Link>
    </nav>
  );
}

const STATUS_VARIANT: Record<EvalStatus, "default" | "secondary" | "destructive" | "outline"> = {
  queued: "secondary",
  running: "outline",
  done: "default",
  failed: "destructive",
};

export function EvalStatusBadge({ status }: { status: EvalStatus }) {
  return (
    <Badge variant={STATUS_VARIANT[status]}>
      {isEvalActive(status) && <LoaderCircle className="animate-spin" />}
      {status}
    </Badge>
  );
}

const METRIC_HELP: Record<
  Exclude<keyof EvalMetrics, "progress">,
  { label: string; help: string }
> = {
  accuracy: { label: "Accuracy", help: "Picked the route you chose, of the cases replayed." },
  precision: {
    label: "Auto-applied right",
    help: "Of the cases at or above the auto-apply threshold, how many were right.",
  },
  coverage: {
    label: "Would auto-apply",
    help: "Cases at or above the auto-apply threshold, of the cases replayed.",
  },
};

/** A ratio as "80%" with "4/5" beside it. */
function RatioCell({ ratio }: { ratio: Ratio }) {
  return (
    <span className="tabular-nums">
      {formatRatio(ratio)}{" "}
      <span className="text-muted-foreground text-xs">{formatFraction(ratio)}</span>
    </span>
  );
}

/** The headline numbers of one eval, as tiles. */
export function EvalMetricTiles({ e }: { e: Omit<ClassifierEval, "cases"> }) {
  const m = evalMetrics(e);
  const tiles = [
    {
      label: "Progress",
      help: "Cases replayed, of all.",
      value: formatFraction(m.progress),
      sub: formatRatio(m.progress),
    },
    ...(["accuracy", "precision", "coverage"] as const).map((k) => ({
      ...METRIC_HELP[k],
      value: formatRatio(m[k]),
      sub: formatFraction(m[k]),
    })),
  ];
  return (
    <div className="bg-border grid grid-cols-2 gap-px border sm:grid-cols-4">
      {tiles.map((t) => (
        <div key={t.label} className="bg-card grid gap-1 p-3" title={t.help}>
          <span className="text-muted-foreground text-xs">{t.label}</span>
          <span className="text-xl font-semibold tabular-nums">{t.value}</span>
          <span className="text-muted-foreground text-xs tabular-nums">{t.sub}</span>
        </div>
      ))}
    </div>
  );
}

/** Past evals, newest first; a row opens the eval. */
export function EvalsTable({ evals }: { evals: Omit<ClassifierEval, "cases">[] }) {
  const navigate = useNavigate();
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Started</TableHead>
          <TableHead>Model</TableHead>
          <TableHead>Status</TableHead>
          <TableHead className="text-right">Progress</TableHead>
          <TableHead className="text-right" title={METRIC_HELP.accuracy.help}>
            {METRIC_HELP.accuracy.label}
          </TableHead>
          <TableHead className="text-right" title={METRIC_HELP.precision.help}>
            {METRIC_HELP.precision.label}
          </TableHead>
          <TableHead className="text-right" title={METRIC_HELP.coverage.help}>
            {METRIC_HELP.coverage.label}
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {evals.map((e) => {
          const m = evalMetrics(e);
          return (
            <TableRow
              key={e.id}
              className="cursor-pointer"
              onClick={() =>
                void navigate({ to: "/decisions/evals/$evalId", params: { evalId: e.id } })
              }
            >
              <TableCell className="text-muted-foreground" title={e.createdAt}>
                <Link
                  to="/decisions/evals/$evalId"
                  params={{ evalId: e.id }}
                  className="hover:underline"
                  onClick={(ev) => ev.stopPropagation()}
                >
                  {formatAge(e.createdAt)}
                </Link>
              </TableCell>
              <TableCell className="max-w-64 truncate font-mono text-xs" title={e.model}>
                {e.model}
              </TableCell>
              <TableCell>
                <EvalStatusBadge status={e.status} />
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatFraction(m.progress)}
              </TableCell>
              <TableCell className="text-right">
                <RatioCell ratio={m.accuracy} />
              </TableCell>
              <TableCell className="text-right" title={`At ≥ ${formatConfidence(e.threshold)}`}>
                <RatioCell ratio={m.precision} />
              </TableCell>
              <TableCell className="text-right">
                <RatioCell ratio={m.coverage} />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
