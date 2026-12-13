import { Badge } from "@scrapbook/ui/components/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { Pager } from "@/components/pager";
import { PAGE_SIZE, parsePage } from "@/lib/records-search";
import { orpc } from "@/utils/orpc";

const listInput = (page: number) =>
  ({
    needsFixing: true,
    sort: "_updatedAt",
    dir: "desc",
    limit: PAGE_SIZE,
    offset: page * PAGE_SIZE,
  }) as const;

export const Route = createFileRoute("/_auth/needs-fixing")({
  validateSearch: (s: Record<string, unknown>): { page?: number } => ({ page: parsePage(s.page) }),
  loaderDeps: ({ search }) => ({ page: search.page ?? 0 }),
  loader: ({ context, deps }) =>
    Promise.all([
      context.queryClient.ensureQueryData(
        orpc.records.list.queryOptions({ input: listInput(deps.page) }),
      ),
      context.queryClient.ensureQueryData(orpc.types.list.queryOptions()),
    ]),
  component: NeedsFixing,
});

function NeedsFixing() {
  const navigate = Route.useNavigate();
  const page = Route.useSearch({ select: (s) => s.page ?? 0 });
  const records = useQuery({
    ...orpc.records.list.queryOptions({ input: listInput(page) }),
    placeholderData: keepPreviousData,
  });
  const items = records.data?.items ?? [];
  const total = records.data?.total ?? 0;
  const types = useQuery(orpc.types.list.queryOptions());
  const typeById = new Map((types.data ?? []).map((t) => [t.id, t]));

  return (
    <div className="mx-auto grid w-full max-w-5xl content-start gap-4 p-4">
      <div className="flex items-center gap-3">
        <h1 className="text-2xl font-semibold">Needs fixing</h1>
        <span className="text-muted-foreground text-sm">{total} records</span>
      </div>
      <p className="text-muted-foreground text-sm">
        Records that saved with invalid data. Open one to fix it; it leaves this list once it
        validates.
      </p>
      <div className="border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Record</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Issues</TableHead>
              <TableHead>Updated</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((r) => {
              const type = r.typeId ? typeById.get(r.typeId) : undefined;
              return (
                <TableRow
                  key={r.id}
                  className="cursor-pointer"
                  onClick={() =>
                    void navigate({ to: "/records/$recordId", params: { recordId: r.id } })
                  }
                >
                  <TableCell className="font-medium">{r.title ?? "Untitled"}</TableCell>
                  <TableCell>{type ? `${type.icon ?? ""} ${type.name}` : "Untyped"}</TableCell>
                  <TableCell>
                    <ul className="grid gap-0.5">
                      {r.issues.map((i, n) => (
                        <li key={n} className="flex items-center gap-1 whitespace-normal">
                          {i.field && <Badge variant="outline">{i.field}</Badge>}
                          <span className="text-destructive">{i.message}</span>
                        </li>
                      ))}
                    </ul>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {new Date(r.updatedAt).toLocaleDateString()}
                  </TableCell>
                </TableRow>
              );
            })}
            {items.length === 0 && (
              <TableRow>
                <TableCell colSpan={4} className="text-muted-foreground py-6 text-center">
                  {total === 0 ? "Nothing needs fixing." : "No records on this page."}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
      <Pager
        page={page}
        pageSize={PAGE_SIZE}
        total={total}
        onPage={(p) => void navigate({ search: { page: p || undefined } })}
      />
    </div>
  );
}
