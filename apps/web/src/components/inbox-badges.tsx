import type { InboxStatus } from "@scrapbook/contract";
import { Badge } from "@scrapbook/ui/components/badge";
import { cn } from "@scrapbook/ui/lib/utils";
import { Bot, LoaderCircle, Mail } from "lucide-react";

import { type EmailSource, emailLabel } from "@/lib/email";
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

/** Marks an item an agent proposed (ADR 0022), with the agent's name. */
export function AgentBadge({ name }: { name: string }) {
  return (
    <Badge
      variant="outline"
      className="border-emerald-500/50 text-emerald-700 dark:text-emerald-400"
      title="Proposed by an agent; nothing happens until you accept it"
    >
      <Bot />
      Agent: {name}
    </Badge>
  );
}

/** Marks an item that arrived by mail (ADR 0028): its purpose and sender. */
export function EmailBadge({ email }: { email: EmailSource }) {
  return (
    <Badge
      variant="outline"
      className="max-w-72 border-amber-500/50 text-amber-700 dark:text-amber-400"
      title={`${emailLabel(email)}. The purpose is source.purpose in rules.`}
    >
      <Mail />
      <span className="truncate">{emailLabel(email)}</span>
    </Badge>
  );
}
