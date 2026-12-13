import type { Action, ConnectorHealth } from "@scrapbook/contract";
import { Badge } from "@scrapbook/ui/components/badge";
import { cn } from "@scrapbook/ui/lib/utils";
import { LoaderCircle } from "lucide-react";

import { healthTone, isPending, runStatusTone } from "@/lib/integrations";

export function RunStatusBadge({ status }: { status: string }) {
  return (
    <Badge variant={runStatusTone(status)}>
      {isPending(status) && <LoaderCircle className="animate-spin" />}
      {status}
    </Badge>
  );
}

const HEALTH_LABEL: Record<ConnectorHealth["status"], string> = {
  ok: "ok",
  degraded: "degraded",
  failing: "failing",
  idle: "idle",
};

export function HealthBadge({ status }: { status: ConnectorHealth["status"] }) {
  return (
    <Badge
      variant={healthTone(status)}
      className={cn(status === "degraded" && "border-amber-500/50 text-amber-600")}
    >
      {HEALTH_LABEL[status]}
    </Badge>
  );
}

export function EffectBadge({ effect }: { effect: Action["effect"] }) {
  return (
    <Badge
      variant={
        effect === "destructive" ? "destructive" : effect === "write" ? "outline" : "secondary"
      }
    >
      {effect}
    </Badge>
  );
}

const METHOD_COLOR: Record<string, string> = {
  GET: "text-sky-600",
  POST: "text-emerald-600",
  PUT: "text-amber-600",
  PATCH: "text-amber-600",
  DELETE: "text-destructive",
};

export function HttpMethod({ method }: { method: string }) {
  const m = method.toUpperCase();
  return (
    <span className={cn("w-12 shrink-0 font-mono text-xs font-semibold", METHOD_COLOR[m])}>
      {m}
    </span>
  );
}
