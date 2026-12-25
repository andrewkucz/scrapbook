import type { Rule } from "@scrapbook/contract";
import { buttonVariants } from "@scrapbook/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@scrapbook/ui/components/empty";
import { Switch } from "@scrapbook/ui/components/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { toast } from "sonner";

import { Term } from "@/components/help";
import { RuleSuggestionsPanel } from "@/components/rule-suggestions";
import { errorMessage } from "@/lib/errors";
import { ruleOutcomeLabel } from "@/lib/inbox";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/rules/")({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(orpc.rules.list.queryOptions()),
      context.queryClient.ensureQueryData(orpc.routes.list.queryOptions()),
      context.queryClient.ensureQueryData(orpc.rules.suggestions.queryOptions()),
    ]),
  component: RulesPage,
});

function RulesPage() {
  const queryClient = useQueryClient();
  const navigate = Route.useNavigate();
  const { data: rules } = useSuspenseQuery(orpc.rules.list.queryOptions());
  const routes = useQuery(orpc.routes.list.queryOptions());
  const routeById = new Map((routes.data ?? []).map((r) => [r.id, r]));
  const sorted = [...rules].sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));

  const toggle = useMutation({
    mutationFn: (rule: Rule) =>
      client.rules.update({
        id: rule.id,
        name: rule.name,
        priority: rule.priority,
        condition: rule.condition,
        outcome: rule.outcome,
        enabled: !rule.enabled,
      }),
    onSuccess: async (saved) => {
      queryClient.setQueryData<Rule[]>(orpc.rules.list.queryKey(), (old) =>
        old?.map((r) => (r.id === saved.id ? saved : r)),
      );
      await queryClient.invalidateQueries({ queryKey: orpc.rules.key() });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Rules</h1>
        <Link to="/rules/new" className={buttonVariants()}>
          <Plus /> New rule
        </Link>
      </div>
      <p className="text-muted-foreground text-sm">
        Rules run first on every inbox item, lowest priority first, and always auto-apply. A rule
        either files the item (and stops) or narrows the candidate{" "}
        <Term id="category">categories</Term> for the rules after it, the AI and triage. "Remember
        for host" in triage adds one here.
      </p>

      <RuleSuggestionsPanel />

      {rules.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No rules yet</EmptyTitle>
            <EmptyDescription>
              Without rules, every item goes to the AI (when it's on) or to triage. The starter
              categories come with a few host rules.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="flex-row justify-center">
            <Link to="/rules/new" className={buttonVariants()}>
              New rule
            </Link>
            <Link to="/routes" className={buttonVariants({ variant: "outline" })}>
              Categories
            </Link>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-16 text-right">Priority</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Condition</TableHead>
                <TableHead>Outcome</TableHead>
                <TableHead className="text-right" title="Items decided or narrowed, last 30 days">
                  Hits
                </TableHead>
                <TableHead>Enabled</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sorted.map((rule) => (
                <TableRow
                  key={rule.id}
                  className="cursor-pointer"
                  onClick={() =>
                    void navigate({ to: "/rules/$ruleId", params: { ruleId: rule.id } })
                  }
                >
                  <TableCell className="text-muted-foreground text-right tabular-nums">
                    {rule.priority}
                  </TableCell>
                  <TableCell className="max-w-56 truncate font-medium">
                    <Link
                      to="/rules/$ruleId"
                      params={{ ruleId: rule.id }}
                      className="hover:underline"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {rule.name}
                    </Link>
                  </TableCell>
                  <TableCell className="max-w-80">
                    <code
                      className="bg-muted block truncate px-1 py-0.5 text-xs"
                      title={rule.condition}
                    >
                      {rule.condition}
                    </code>
                  </TableCell>
                  <TableCell className="max-w-64 truncate">
                    <span className={rule.outcome.kind === "narrow" ? "text-muted-foreground" : ""}>
                      {rule.outcome.kind === "route" && "→ "}
                      {ruleOutcomeLabel(rule.outcome, routeById)}
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{rule.hits}</TableCell>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <Switch
                      aria-label={rule.enabled ? "Disable rule" : "Enable rule"}
                      checked={rule.enabled}
                      disabled={toggle.isPending && toggle.variables?.id === rule.id}
                      onCheckedChange={() => toggle.mutate(rule)}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
