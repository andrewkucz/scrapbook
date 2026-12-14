import { Badge } from "@scrapbook/ui/components/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";

import { EnricherEditor } from "@/components/enricher-editor";
import { orpc } from "@/utils/orpc";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CUSTOM = { "custom-http": "http", "custom-scrapeloom": "scrapeloom" } as const;

type NewSearch = { preset?: string; typeId?: string };

export const Route = createFileRoute("/_auth/enrichers/new")({
  // `preset` is a preset key, or custom-http / custom-scrapeloom; without one, the page offers
  // the choice.
  validateSearch: (s: Record<string, unknown>): NewSearch => ({
    preset: typeof s.preset === "string" && s.preset ? s.preset : undefined,
    typeId: typeof s.typeId === "string" && UUID.test(s.typeId) ? s.typeId : undefined,
  }),
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(orpc.enrichers.presets.queryOptions({ input: {} })),
      context.queryClient.ensureQueryData(orpc.types.list.queryOptions()),
    ]),
  component: NewEnricher,
});

function NewEnricher() {
  const { preset: key, typeId } = Route.useSearch();
  const presets = useQuery(orpc.enrichers.presets.queryOptions({ input: {} }));
  const preset = presets.data?.presets.find((p) => p.key === key);
  const custom = key && key in CUSTOM ? CUSTOM[key as keyof typeof CUSTOM] : undefined;
  const chosen = !!preset || !!custom;

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">New enricher{preset ? `: ${preset.name}` : ""}</h1>
        {chosen && (
          <Link
            to="/enrichers/new"
            search={typeId ? { typeId } : {}}
            className="text-muted-foreground text-sm underline"
          >
            Start from something else
          </Link>
        )}
      </div>
      {chosen ? (
        <EnricherEditor key={key} preset={preset} kind={custom} initialTypeId={typeId} />
      ) : (
        <>
          <p className="text-muted-foreground text-sm">
            Start from a preset for a known service (adjust its mapping to your type's field keys),
            or configure your own.
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {presets.data?.presets.map((p) => (
              <Link
                key={p.key}
                to="/enrichers/new"
                search={{ preset: p.key, typeId }}
                className="hover:bg-muted/50 block"
              >
                <Card size="sm" className="h-full">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      {p.name}
                      <Badge variant="secondary">{p.kind}</Badge>
                    </CardTitle>
                    <CardDescription>{p.description}</CardDescription>
                  </CardHeader>
                  <CardContent className="text-muted-foreground text-xs">
                    {p.credential ? p.credential.help : "No key needed."}
                  </CardContent>
                </Card>
              </Link>
            ))}
            <Link
              to="/enrichers/new"
              search={{ preset: "custom-http", typeId }}
              className="hover:bg-muted/50 block"
            >
              <Card size="sm" className="h-full">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    Custom HTTP <Badge variant="secondary">http</Badge>
                  </CardTitle>
                  <CardDescription>
                    Any JSON API with a search endpoint, a lookup by id, or both.
                  </CardDescription>
                </CardHeader>
              </Card>
            </Link>
            <Link
              to="/enrichers/new"
              search={{ preset: "custom-scrapeloom", typeId }}
              className="hover:bg-muted/50 block"
            >
              <Card size="sm" className="h-full">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    Custom ScrapeLoom <Badge variant="secondary">scrapeloom</Badge>
                  </CardTitle>
                  <CardDescription>
                    Run a ScrapeLoom definition on the record's URL:{" "}
                    {presets.data?.definitions.map((d) => d.name).join(", ") || "none available"}.
                  </CardDescription>
                </CardHeader>
              </Card>
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
