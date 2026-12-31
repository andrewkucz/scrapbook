import { Badge } from "@scrapbook/ui/components/badge";
import { buttonVariants } from "@scrapbook/ui/components/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@scrapbook/ui/components/empty";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Library, Plus } from "lucide-react";

import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/types/")({
  loader: ({ context }) => context.queryClient.ensureQueryData(orpc.types.list.queryOptions()),
  component: TypesIndex,
});

function TypesIndex() {
  const { data } = useSuspenseQuery(orpc.types.list.queryOptions());
  // Those kept as lists are under Lists.
  const types = data.filter((t) => !t.settings.list);
  return (
    <div className="mx-auto grid w-full max-w-3xl content-start gap-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Types</h1>
        <div className="flex gap-2">
          <Link to="/types/library" className={buttonVariants({ variant: "outline" })}>
            <Library /> Library
          </Link>
          <Link to="/types/new" className={buttonVariants()}>
            <Plus /> New type
          </Link>
        </div>
      </div>
      {types.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No types yet</EmptyTitle>
            <EmptyDescription>
              A type is something you keep records of, with fields you choose. Add a ready-made one
              from the <Link to="/types/library">library</Link>, or make your own. For plain lines
              of text, make a <Link to="/lists">list</Link>.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="divide-border grid divide-y border">
          {types.map((t) => (
            <Link
              key={t.id}
              to="/types/$typeId"
              params={{ typeId: t.id }}
              className="hover:bg-muted/50 flex items-center gap-3 px-3 py-2"
            >
              <span className="w-6 text-center text-lg">{t.icon}</span>
              <span className="grid">
                <span className="font-medium">{t.name}</span>
                <span className="text-muted-foreground text-xs">
                  {t.fields.length} field{t.fields.length === 1 ? "" : "s"} ·{" "}
                  <code>{t.sqlView}</code>
                </span>
              </span>
              <span className="ml-auto flex items-center gap-2 text-sm">
                {t.invalidCount > 0 && (
                  <Badge variant="destructive">{t.invalidCount} need fixing</Badge>
                )}
                <span className="text-muted-foreground tabular-nums">
                  {t.recordCount} record{t.recordCount === 1 ? "" : "s"}
                </span>
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
