import { Badge } from "@scrapbook/ui/components/badge";
import { buttonVariants } from "@scrapbook/ui/components/button";
import { FIELD_KIND_INFO } from "@scrapbook/fields/defs";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Plus } from "lucide-react";

import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/traits/")({
  loader: ({ context }) => context.queryClient.ensureQueryData(orpc.traits.list.queryOptions()),
  component: TraitsIndex,
});

function TraitsIndex() {
  const { data: traits } = useSuspenseQuery(orpc.traits.list.queryOptions());
  return (
    <div className="mx-auto grid w-full max-w-3xl content-start gap-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Traits</h1>
        <Link to="/traits/new" className={buttonVariants()}>
          <Plus /> New trait
        </Link>
      </div>
      <p className="text-muted-foreground text-sm">
        Reusable bundles of fields. Pick them when creating a type: their fields are copied in, and
        later trait edits don't change existing types.
      </p>
      {traits.length === 0 ? (
        <p className="text-muted-foreground text-sm">No traits yet.</p>
      ) : (
        <div className="divide-border grid divide-y border">
          {traits.map((t) => (
            <Link
              key={t.id}
              to="/traits/$traitId"
              params={{ traitId: t.id }}
              className="hover:bg-muted/50 grid gap-1 px-3 py-2"
            >
              <span className="flex items-center gap-2">
                <span className="font-medium">{t.name}</span>
                <span className="text-muted-foreground text-xs">v{t.version}</span>
              </span>
              {t.description && (
                <span className="text-muted-foreground text-xs">{t.description}</span>
              )}
              <span className="flex flex-wrap gap-1">
                {t.fields.map((f) => (
                  <Badge key={f.id} variant="outline">
                    {f.name} · {FIELD_KIND_INFO[f.kind].label}
                  </Badge>
                ))}
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
