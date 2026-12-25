import { Badge } from "@scrapbook/ui/components/badge";
import { Button } from "@scrapbook/ui/components/button";
import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { X } from "lucide-react";

import { Term } from "@/components/help";
import { Pager } from "@/components/pager";
import { RunsTable } from "@/components/runs-table";
import {
  RUNS_PAGE_SIZE,
  RUN_STATUSES,
  parseRunStatus,
  parseRunsSearch,
  pollWhilePending,
  runsListInput,
} from "@/lib/integrations";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/runs/")({
  validateSearch: parseRunsSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ context, deps }) =>
    Promise.all([
      context.queryClient.ensureQueryData(
        orpc.runs.list.queryOptions({ input: runsListInput(deps) }),
      ),
      context.queryClient.ensureQueryData(orpc.destinations.list.queryOptions({ input: {} })),
    ]),
  component: RunsIndex,
});

function RunsIndex() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const runs = useQuery({
    ...orpc.runs.list.queryOptions({ input: runsListInput(search) }),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => pollWhilePending(q.state.data?.items),
  });
  const destinations = useQuery(orpc.destinations.list.queryOptions({ input: {} }));
  const page = search.page ?? 0;
  const total = runs.data?.total ?? 0;
  const filtered = !!(search.status || search.destinationId || search.provider || search.recordId);

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex items-center gap-3">
        <h1 className="text-2xl font-semibold">Send log</h1>
        <span className="text-muted-foreground text-sm">
          {total} {total === 1 ? "send" : "sends"}
        </span>
      </div>
      <p className="text-muted-foreground text-sm">
        Every send to a <Term id="destination">destination</Term>, with its result. Network errors
        and 5xx responses are retried with backoff; other failures stop and can be retried by hand.
      </p>

      <div className="flex flex-wrap items-center gap-3">
        <NativeSelect
          aria-label="Status"
          value={search.status ?? ""}
          onChange={(e) =>
            void navigate({
              search: (s) => ({ ...s, status: parseRunStatus(e.target.value), page: undefined }),
            })
          }
        >
          <NativeSelectOption value="">Any status</NativeSelectOption>
          {RUN_STATUSES.map((s) => (
            <NativeSelectOption key={s} value={s}>
              {s}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label="Destination"
          value={search.destinationId ?? ""}
          onChange={(e) =>
            void navigate({
              search: (s) => ({
                ...s,
                destinationId: e.target.value || undefined,
                page: undefined,
              }),
            })
          }
        >
          <NativeSelectOption value="">Any destination</NativeSelectOption>
          {destinations.data?.map((d) => (
            <NativeSelectOption key={d.id} value={d.id}>
              {d.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {search.provider && (
          <Badge variant="outline" className="h-7 gap-1 pr-0.5">
            App <code>{search.provider}</code>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Clear app filter"
              onClick={() =>
                void navigate({ search: (s) => ({ ...s, provider: undefined, page: undefined }) })
              }
            >
              <X />
            </Button>
          </Badge>
        )}
        {filtered && (
          <Button variant="ghost" size="sm" onClick={() => void navigate({ search: {} })}>
            Clear filters
          </Button>
        )}
      </div>

      <div className="border">
        <RunsTable
          runs={runs.data?.items}
          empty={filtered ? "No sends match these filters." : "No sends yet."}
        />
      </div>
      <Pager
        page={page}
        pageSize={RUNS_PAGE_SIZE}
        total={total}
        onPage={(p) => void navigate({ search: (s) => ({ ...s, page: p || undefined }) })}
      />
    </div>
  );
}
