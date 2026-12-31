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
import type { TypeDef, View } from "@scrapbook/contract";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Plus, Settings2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Pager } from "@/components/pager";
import { RecordsTable } from "@/components/records-table";
import { TraitUpdatesNotice } from "@/components/trait-diff-dialog";
import { TriggersTable } from "@/components/triggers-table";
import { ViewBody } from "@/components/views/view-body";
import { ViewEditorDialog } from "@/components/views/view-editor";
import { ViewTabs } from "@/components/views/view-tabs";
import { errorMessage } from "@/lib/errors";
import {
  PAGE_SIZE,
  type RecordsSearch,
  parseRecordsSearch,
  recordsListInput,
} from "@/lib/records-search";
import { useDebounced } from "@/lib/use-debounced";
import { parseViewParam, viewRecordsInput } from "@/lib/views";
import { client, orpc } from "@/utils/orpc";

type TypePageSearch = RecordsSearch & { view?: string };

export const Route = createFileRoute("/_auth/types/$typeId/")({
  validateSearch: (s: Record<string, unknown>): TypePageSearch => ({
    ...parseRecordsSearch(s),
    view: parseViewParam(s.view),
  }),
  loaderDeps: ({ search }) => search,
  loader: async ({ context, params, deps }) => {
    const { queryClient } = context;
    const [type, views] = await Promise.all([
      queryClient.ensureQueryData(orpc.types.get.queryOptions({ input: { id: params.typeId } })),
      queryClient.ensureQueryData(
        orpc.views.list.queryOptions({ input: { typeId: params.typeId } }),
      ),
      queryClient.ensureQueryData(
        orpc.triggers.list.queryOptions({ input: { typeId: params.typeId } }),
      ),
    ]);
    const view = views.find((v) => v.id === deps.view);
    if (!view) {
      await queryClient.ensureQueryData(
        orpc.records.list.queryOptions({ input: recordsListInput(params.typeId, deps) }),
      );
    } else if (view.issues.length === 0) {
      await queryClient.ensureQueryData(
        orpc.records.list.queryOptions({
          input: viewRecordsInput(type, view, { page: deps.page }),
        }),
      );
    }
  },
  component: TypeRecords,
});

function TypeRecords() {
  const { typeId } = Route.useParams();
  const search = Route.useSearch();
  const { data: type } = useSuspenseQuery(orpc.types.get.queryOptions({ input: { id: typeId } }));
  const { data: views } = useSuspenseQuery(orpc.views.list.queryOptions({ input: { typeId } }));
  const activeView = views.find((v) => v.id === search.view);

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
      <TraitUpdatesNotice typeId={typeId} />

      <TypeViews type={type} views={views} activeView={activeView} />

      {!activeView && <ImplicitTable type={type} />}

      <TypeTriggers typeId={typeId} />
    </div>
  );
}

/** Tabs, the add/edit dialog and delete confirmation; the selected saved view's body. */
function TypeViews({
  type,
  views,
  activeView,
}: {
  type: TypeDef;
  views: View[];
  activeView: View | undefined;
}) {
  const navigate = Route.useNavigate();
  const { page = 0 } = Route.useSearch();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<{ view?: View } | null>(null);
  const [deleting, setDeleting] = useState<View | null>(null);

  const remove = useMutation({
    mutationFn: (view: View) => client.views.delete({ id: view.id }),
    onSuccess: async (_ok, view) => {
      setDeleting(null);
      if (view.id === activeView?.id) {
        await navigate({
          search: (s) => ({ ...s, view: undefined, page: undefined }),
          replace: true,
        });
      }
      await queryClient.invalidateQueries({
        queryKey: orpc.views.list.key({ input: { typeId: type.id } }),
      });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <>
      <ViewTabs
        typeId={type.id}
        views={views}
        activeId={activeView?.id}
        onAdd={() => setEditing({})}
        onEdit={(view) => setEditing({ view })}
        onDelete={setDeleting}
      />
      {activeView && (
        <ViewBody
          type={type}
          view={activeView}
          page={page}
          onPage={(p) => void navigate({ search: (s) => ({ ...s, page: p || undefined }) })}
          onFix={() => setEditing({ view: activeView })}
        />
      )}
      <ViewEditorDialog
        type={type}
        view={editing?.view}
        open={!!editing}
        onOpenChange={(open) => !open && setEditing(null)}
        onSaved={(view) =>
          void navigate({ search: (s) => ({ ...s, view: view.id, page: undefined }) })
        }
      />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete the view "${deleting?.name ?? ""}"?`}
        confirmLabel="Delete view"
        destructive
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting)}
      >
        Records aren't affected; only this way of showing them goes.
      </ConfirmDialog>
    </>
  );
}

/** The implicit table every type has: search, "needs fixing", sortable columns, paging. */
function ImplicitTable({ type }: { type: TypeDef }) {
  const typeId = type.id;
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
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
    <>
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
    </>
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
