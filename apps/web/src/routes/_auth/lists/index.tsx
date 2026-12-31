import { Badge } from "@scrapbook/ui/components/badge";
import { Button } from "@scrapbook/ui/components/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@scrapbook/ui/components/empty";
import { Input } from "@scrapbook/ui/components/input";
import { isPlainList } from "@scrapbook/fields/defs";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/lists/")({
  loader: ({ context }) => context.queryClient.ensureQueryData(orpc.types.list.queryOptions()),
  component: ListsIndex,
});

/** Types kept as lists (ADR 0043). A new one needs only a name. */
function ListsIndex() {
  const { data: types } = useSuspenseQuery(orpc.types.list.queryOptions());
  const lists = types.filter((t) => t.settings.list);
  return (
    <div className="mx-auto grid w-full max-w-3xl content-start gap-4 p-4">
      <h1 className="text-2xl font-semibold">Lists</h1>
      <NewList />
      {lists.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No lists yet</EmptyTitle>
            <EmptyDescription>
              A list is lines of text. Name one above and start typing; add fields later if you want
              to track more about each item.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="divide-border grid divide-y border">
          {lists.map((t) => (
            <Link
              key={t.id}
              to="/types/$typeId"
              params={{ typeId: t.id }}
              className="hover:bg-muted/50 flex items-center gap-3 px-3 py-2"
            >
              <span className="w-6 text-center text-lg">{t.icon || "•"}</span>
              <span className="grid min-w-0">
                <span className="truncate font-medium">{t.name}</span>
                {!isPlainList(t) && (
                  <span className="text-muted-foreground text-xs">{t.fields.length} fields</span>
                )}
              </span>
              <span className="ml-auto flex shrink-0 items-center gap-2 text-sm">
                {t.invalidCount > 0 && (
                  <Badge variant="destructive">{t.invalidCount} need fixing</Badge>
                )}
                <span className="text-muted-foreground tabular-nums">
                  {t.recordCount} item{t.recordCount === 1 ? "" : "s"}
                </span>
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function NewList() {
  const [name, setName] = useState("");
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const create = useMutation({
    mutationFn: () => client.types.create({ name: name.trim(), settings: { list: true } }),
    onSuccess: async (list) => {
      await queryClient.invalidateQueries({ queryKey: orpc.types.key() });
      await navigate({ to: "/types/$typeId", params: { typeId: list.id } });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim() && !create.isPending) create.mutate();
      }}
    >
      <Input
        aria-label="New list name"
        placeholder="New list, e.g. Gift ideas"
        value={name}
        maxLength={100}
        onChange={(e) => setName(e.target.value)}
      />
      <Button type="submit" disabled={!name.trim() || create.isPending}>
        <Plus /> Create list
      </Button>
    </form>
  );
}
