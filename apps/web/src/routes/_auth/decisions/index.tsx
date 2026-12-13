import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";

import { DecisionsTable } from "@/components/decisions-table";
import { DecisionsTabs } from "@/components/evals";
import { Pager } from "@/components/pager";
import {
  DECIDED_BY,
  DECISIONS_PAGE_SIZE,
  decisionsListInput,
  parseDecisionsSearch,
} from "@/lib/inbox";
import { orpc } from "@/utils/orpc";

const DECIDED_BY_LABEL = { rule: "Rules", llm: "LLM", user: "You (triage)" } as const;

export const Route = createFileRoute("/_auth/decisions/")({
  validateSearch: parseDecisionsSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ context, deps }) =>
    context.queryClient.ensureQueryData(
      orpc.decisions.list.queryOptions({ input: decisionsListInput(deps) }),
    ),
  component: DecisionsPage,
});

function DecisionsPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const decisions = useQuery({
    ...orpc.decisions.list.queryOptions({ input: decisionsListInput(search) }),
    placeholderData: keepPreviousData,
  });
  const stats = useQuery(orpc.inbox.stats.queryOptions());
  const total = decisions.data?.total ?? 0;

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex items-center gap-3">
        <h1 className="text-2xl font-semibold">Decisions</h1>
        <span className="text-muted-foreground text-sm">
          {total} {total === 1 ? "decision" : "decisions"}
        </span>
      </div>
      <DecisionsTabs current="log" />
      <p className="text-muted-foreground text-sm">
        Every routing decision, with the signals and candidates it was made from: by a{" "}
        <Link to="/rules" className="underline">
          rule
        </Link>
        , by the classifier's LLM step, or by you in{" "}
        <Link to="/inbox" className="underline">
          triage
        </Link>
        . Use it to tune route descriptions, rules and the auto-apply threshold.
      </p>
      {stats.data && (
        <p className="text-muted-foreground text-xs">
          Last 30 days: {stats.data.decided.rule} by rules, {stats.data.decided.llm} by the LLM,{" "}
          {stats.data.decided.user} by you.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <NativeSelect
          aria-label="Decided by"
          value={search.decidedBy ?? ""}
          onChange={(e) =>
            void navigate({
              search: {
                decidedBy: DECIDED_BY.find((d) => d === e.target.value),
                page: undefined,
              },
            })
          }
        >
          <NativeSelectOption value="">Decided by anyone</NativeSelectOption>
          {DECIDED_BY.map((d) => (
            <NativeSelectOption key={d} value={d}>
              {DECIDED_BY_LABEL[d]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>

      <div className="border">
        <DecisionsTable
          decisions={decisions.data?.items}
          empty={search.decidedBy ? "No decisions match this filter." : "No decisions yet."}
        />
      </div>
      <Pager
        page={search.page ?? 0}
        pageSize={DECISIONS_PAGE_SIZE}
        total={total}
        onPage={(p) => void navigate({ search: (s) => ({ ...s, page: p || undefined }) })}
      />
    </div>
  );
}
