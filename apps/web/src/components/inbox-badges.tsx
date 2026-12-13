import type { InboxStatus } from "@scrapbook/contract";
import { Badge } from "@scrapbook/ui/components/badge";
import { cn } from "@scrapbook/ui/lib/utils";
import { LoaderCircle } from "lucide-react";

import type { DecidedBy } from "@/lib/inbox";

const STATUS: Record<
  InboxStatus,
  { label: string; variant: "default" | "secondary" | "destructive" | "outline" }
> = {
  new: { label: "processing", variant: "secondary" },
  triage: { label: "triage", variant: "outline" },
  done: { label: "done", variant: "default" },
  failed: { label: "failed", variant: "destructive" },
  dismissed: { label: "dismissed", variant: "secondary" },
};

export function InboxStatusBadge({ status }: { status: InboxStatus }) {
  const s = STATUS[status];
  return (
    <Badge variant={s.variant}>
      {status === "new" && <LoaderCircle className="animate-spin" />}
      {s.label}
    </Badge>
  );
}

const DECIDED_BY: Record<DecidedBy, { label: string; className: string }> = {
  rule: { label: "rule", className: "border-sky-500/50 text-sky-600 dark:text-sky-400" },
  llm: { label: "LLM", className: "border-violet-500/50 text-violet-600 dark:text-violet-400" },
  user: { label: "you", className: "" },
};

/** Who made a decision: a rule, the classifier's LLM step, or a person in triage. */
export function DecidedByBadge({ by }: { by: DecidedBy }) {
  return (
    <Badge variant="outline" className={cn(DECIDED_BY[by].className)}>
      {DECIDED_BY[by].label}
    </Badge>
  );
}
