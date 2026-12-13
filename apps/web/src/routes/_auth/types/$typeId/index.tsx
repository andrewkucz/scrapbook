import { Badge } from "@scrapbook/ui/components/badge";
import { buttonVariants } from "@scrapbook/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { Switch } from "@scrapbook/ui/components/switch";
import { keepPreviousData, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Plus, Settings2 } from "lucide-react";
import { useEffect, useState } from "react";

import { Pager } from "@/components/pager";
import { RecordsTable } from "@/components/records-table";
import { TriggersTable } from "@/components/triggers-table";
import { PAGE_SIZE, parseRecordsSearch, recordsListInput } from "@/lib/records-search";
import { useDebounced } from "@/lib/use-debounced";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/types/$typeId/")({
  validateSearch: parseRecordsSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ context, params, deps }) =>
    Promise.all([
      context.queryClient.ensureQueryData(
        orpc.types.get.queryOptions({ input: { id: params.typeId } }),
      ),
      context.queryClient.ensureQueryData(
        orpc.records.list.queryOptions({ input: recordsListInput(params.typeId, deps) }),
      ),
      context.queryClient.ensureQueryData(
        orpc.triggers.list.queryOptions({ input: { typeId: params.typeId } }),
      ),
    ]),
  component: TypeRecords,
});

function TypeRecords() {
  const { typeId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { data: type } = useSuspenseQuery(orpc.types.get.queryOptions({ input: { id: typeId } }));
  const records = useQuery({
    ...orpc.records.list.queryOptions({ input: recordsListInput(typeId, search) }),
    placeholderData: keepPreviousData,
  });

  const [q, setQ] = useState(search.q ?? "");
  const debouncedQ = useDebounced(q, 300);
  useEffect(() => {
    if ((debouncedQ || undefined) !== search.q) {
      void navigate({
        search: (s) => ({ ...s, q: debouncedQ || undefined, page: undefined }),
        replace: true,
      });
    }
  }, [debouncedQ, search.q, navigate]);

  const page = search.page ?? 0;

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">
          {type.icon} {type.name}
        </h1>
        <span className="text-muted-foreground text-sm">{type.recordCount} records</span>
        {type.invalidCount > 0 && (
          <Badge variant="destructive">{type.invalidCount} need fixing</Badge>
        )}
        <span className="ml-auto flex gap-2">
          <Link
            to="/types/$typeId/edit"
            params={{ typeId }}
            className={buttonVariants({ variant: "outline" })}
          >
            <Settings2 /> Edit type
          </Link>
          <Link to="/types/$typeId/new" params={{ typeId }} className={buttonVariants()}>
            <Plus /> New record
          </Link>
        </span>
      </div>
      <p className="text-muted-foreground text-xs">
        Query it in SQL as <code className="text-foreground">{type.sqlView}</code>
      </p>

      <div className="flex flex-wrap items-center gap-4">
        <Input
          className="max-w-xs"
          placeholder="Search titles…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <Label className="flex items-center gap-2 text-sm">
          <Switch
            checked={!!search.fixing}
            onCheckedChange={(on) =>
              void navigate({ search: (s) => ({ ...s, fixing: on || undefined, page: undefined }) })
            }
          />
          Needs fixing only
        </Label>
      </div>

      <div className="border">
        <RecordsTable
          type={type}
          records={records.data?.items}
          sort={{ sort: search.sort ?? "_updatedAt", dir: search.dir ?? "desc" }}
          onSort={(s) => void navigate({ search: (prev) => ({ ...prev, ...s, page: undefined }) })}
          onOpen={(r) => void navigate({ to: "/records/$recordId", params: { recordId: r.id } })}
        />
      </div>

      <Pager
        page={page}
        pageSize={PAGE_SIZE}
        total={records.data?.total ?? 0}
        onPage={(p) => void navigate({ search: (s) => ({ ...s, page: p || undefined }) })}
      />

      <TypeTriggers typeId={typeId} />
    </div>
  );
}

/** What this type's records are sent on: its triggers, and a way to add one. */
function TypeTriggers({ typeId }: { typeId: string }) {
  const triggers = useQuery(orpc.triggers.list.queryOptions({ input: { typeId } }));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Triggers</CardTitle>
        <CardDescription>
          Send a record to a destination when it reaches a state, e.g. when its status becomes
          "done".
        </CardDescription>
        <CardAction>
          <Link
            to="/triggers/new"
            search={{ typeId }}
            className={buttonVariants({ size: "sm", variant: "outline" })}
          >
            <Plus /> Add trigger
          </Link>
        </CardAction>
      </CardHeader>
      <CardContent className="px-0">
        <TriggersTable
          triggers={triggers.data ?? []}
          hideType
          empty={triggers.isPending ? "Loading…" : "No triggers for this type."}
        />
      </CardContent>
    </Card>
  );
}
