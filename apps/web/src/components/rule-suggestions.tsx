import type { RuleSuggestion } from "@scrapbook/contract";
import { Button } from "@scrapbook/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Lightbulb, Plus, X } from "lucide-react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { suggestedRulesLabel, suggestionAgreement } from "@/lib/learning";
import { client, orpc } from "@/utils/orpc";

/**
 * "The last 5 links from this host went to X": host rules suggested from the decision log,
 * each one tap to create or dismiss.
 */
export function RuleSuggestionsPanel() {
  const queryClient = useQueryClient();
  const suggestions = useQuery(orpc.rules.suggestions.queryOptions());
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.rules.suggestions.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.rules.list.key() }),
    ]);
  const dropLocally = (key: string) =>
    queryClient.setQueryData<RuleSuggestion[]>(orpc.rules.suggestions.queryKey(), (old) =>
      old?.filter((s) => s.key !== key),
    );

  const create = useMutation({
    mutationFn: (s: RuleSuggestion) => client.rules.create(s.rule),
    onSuccess: async (rule, s) => {
      toast.success(`Added rule "${rule.name}"`);
      dropLocally(s.key);
      await refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const dismiss = useMutation({
    mutationFn: (s: RuleSuggestion) => client.rules.dismissSuggestion({ key: s.key }),
    onSuccess: async (_r, s) => {
      dropLocally(s.key);
      await refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const items = suggestions.data ?? [];
  if (items.length === 0) return null;
  const busy = (s: RuleSuggestion) =>
    (create.isPending && create.variables?.key === s.key) ||
    (dismiss.isPending && dismiss.variables?.key === s.key);

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Lightbulb className="text-muted-foreground size-4" /> Suggested rules
        </CardTitle>
        <CardDescription>
          Recent items from these hosts were all filed as the same category, and no rule decides
          them yet. A rule would file the next ones without asking.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {items.map((s) => (
            <li key={s.key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2 text-sm">
              <span className="min-w-0 flex-1">
                <code className="bg-muted px-1 py-0.5 text-xs">{s.host}</code>
                <span className="text-muted-foreground"> → </span>
                <strong>{s.routePath.join(" › ")}</strong>
                <span
                  className="text-muted-foreground ml-2 text-xs tabular-nums"
                  title="Items from this host filed as this category, of all filed, last 90 days"
                >
                  {suggestionAgreement(s)}
                </span>
              </span>
              <span className="flex items-center gap-1.5">
                <Button size="sm" disabled={busy(s)} onClick={() => create.mutate(s)}>
                  <Plus /> Create rule
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy(s)}
                  onClick={() => dismiss.mutate(s)}
                >
                  <X /> Dismiss
                </Button>
              </span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

/** One line on the inbox when suggestions are waiting on the rules page. */
export function RuleSuggestionsBanner() {
  const suggestions = useQuery(orpc.rules.suggestions.queryOptions());
  const n = suggestions.data?.length ?? 0;
  if (n === 0) return null;
  return (
    <Link
      to="/rules"
      className="text-muted-foreground bg-muted/50 hover:text-foreground flex items-center gap-2 px-2 py-1.5 text-xs"
    >
      <Lightbulb className="size-3.5 shrink-0" />
      <span>
        {suggestedRulesLabel(n)}: <span className="underline underline-offset-2">make them →</span>
      </span>
    </Link>
  );
}
