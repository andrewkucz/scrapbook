import { Card, CardDescription, CardHeader, CardTitle } from "@scrapbook/ui/components/card";
import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";

import { ExporterEditor } from "@/components/exporter-editor";
import { orpc } from "@/utils/orpc";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type NewSearch = { template?: string; typeId?: string };

export const Route = createFileRoute("/_auth/exporters/new")({
  // `template` is a template key or "blank"; without one, the page offers the choice.
  validateSearch: (s: Record<string, unknown>): NewSearch => ({
    template: typeof s.template === "string" && s.template ? s.template : undefined,
    typeId: typeof s.typeId === "string" && UUID.test(s.typeId) ? s.typeId : undefined,
  }),
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(orpc.exporters.templates.queryOptions({ input: {} })),
      context.queryClient.ensureQueryData(orpc.types.list.queryOptions()),
    ]),
  component: NewExporter,
});

function NewExporter() {
  const { template: templateKey, typeId } = Route.useSearch();
  const templates = useQuery(orpc.exporters.templates.queryOptions({ input: {} }));
  const template = templates.data?.find((t) => t.key === templateKey);
  const chosen = templateKey === "blank" || !!template;

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">
          New exporter{template ? `: ${template.name}` : ""}
        </h1>
        {chosen && (
          <Link
            to="/exporters/new"
            search={typeId ? { typeId } : {}}
            className="text-muted-foreground text-sm underline"
          >
            Start from something else
          </Link>
        )}
      </div>
      {chosen ? (
        <ExporterEditor key={templateKey} template={template} initialTypeId={typeId} />
      ) : (
        <>
          <p className="text-muted-foreground text-sm">
            Start from a template for another app's import format, or from a blank mapping.
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {templates.data?.map((t) => (
              <Link
                key={t.key}
                to="/exporters/new"
                search={{ template: t.key, typeId }}
                className="hover:bg-muted/50 block"
              >
                <Card size="sm" className="h-full">
                  <CardHeader>
                    <CardTitle>
                      {t.name}{" "}
                      <span className="text-muted-foreground text-xs font-normal uppercase">
                        {t.format}
                      </span>
                    </CardTitle>
                    <CardDescription>{t.description}</CardDescription>
                  </CardHeader>
                </Card>
              </Link>
            ))}
            <Link
              to="/exporters/new"
              search={{ template: "blank", typeId }}
              className="hover:bg-muted/50 block"
            >
              <Card size="sm" className="h-full">
                <CardHeader>
                  <CardTitle>Blank</CardTitle>
                  <CardDescription>Write the mapping yourself.</CardDescription>
                </CardHeader>
              </Card>
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
