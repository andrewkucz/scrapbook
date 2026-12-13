import { Badge } from "@scrapbook/ui/components/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { orpc } from "@/utils/orpc";

const input = { needsFixing: true, sort: "_updatedAt", dir: "desc", limit: 200 } as const;

export const Route = createFileRoute("/_auth/needs-fixing")({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(orpc.records.list.queryOptions({ input })),
      context.queryClient.ensureQueryData(orpc.types.list.queryOptions()),
    ]),
  component: NeedsFixing,
});

function NeedsFixing() {
  const navigate = useNavigate();
  const { data } = useSuspenseQuery(orpc.records.list.queryOptions({ input }));
  const types = useQuery(orpc.types.list.queryOptions());
  const typeById = new Map((types.data ?? []).map((t) => [t.id, t]));

  return (
    <div className="mx-auto grid w-full max-w-5xl content-start gap-4 p-4">
      <div className="flex items-center gap-3">
        <h1 className="text-2xl font-semibold">Needs fixing</h1>
        <span className="text-muted-foreground text-sm">{data.total} records</span>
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
            {data.items.map((r) => {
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
            {data.items.length === 0 && (
              <TableRow>
                <TableCell colSpan={4} className="text-muted-foreground py-6 text-center">
                  Nothing needs fixing.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
