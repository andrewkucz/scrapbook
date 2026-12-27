import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@scrapbook/ui/components/empty";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/sites/new")({
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(orpc.sites.available.queryOptions({ input: {} })),
  component: LinkSite,
});

/** Picks a Scrape Weaver site to link to this workspace (ADR 0038). */
function LinkSite() {
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const { data } = useSuspenseQuery(orpc.sites.available.queryOptions({ input: {} }));
  const [error, setError] = useState<string | null>(null);

  const link = useMutation({
    mutationFn: (weaverSite: string) => client.sites.link({ weaverSite }),
    onMutate: () => setError(null),
    onSuccess: async (site) => {
      toast.success(`Linked ${site.name}`);
      await queryClient.invalidateQueries({ queryKey: orpc.sites.key() });
      await queryClient.invalidateQueries({ queryKey: orpc.connectors.key() });
      await navigate({ to: "/sites/$siteId", params: { siteId: site.id } });
    },
    onError: (e) => setError(errorMessage(e)),
  });

  if (!data.configured) {
    return (
      <div className="mx-auto grid w-full max-w-3xl content-start gap-4 p-4">
        <h1 className="text-2xl font-semibold">Link a website</h1>
        <Alert>
          <AlertTitle>Scrape Weaver isn't set up</AlertTitle>
          <AlertDescription>
            Websites live in Scrape Weaver. Set <code>SCRAPE_WEAVER_URL</code> and{" "}
            <code>SCRAPE_WEAVER_TOKEN</code> (an API token made in Scrape Weaver) on the server.
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <div className="mx-auto grid w-full max-w-3xl content-start gap-4 p-4">
      <h1 className="text-2xl font-semibold">Link a website</h1>
      <p className="text-muted-foreground text-sm">
        Add a site, its sign-in and its logins in{" "}
        <a href={data.url ?? undefined} target="_blank" rel="noreferrer" className="underline">
          Scrape Weaver
        </a>
        , then link it here. Its key here is its slug.
      </p>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>Not linked</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {data.sites.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No sites in Scrape Weaver yet</EmptyTitle>
            <EmptyDescription>
              <a href={data.url ?? undefined} target="_blank" rel="noreferrer">
                Add one there
              </a>
              , then come back.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        data.sites.map((s) => (
          <Card key={s.id}>
            <CardHeader>
              <CardTitle>{s.name}</CardTitle>
              <CardDescription className="break-all">
                {s.domains.join(", ")} · {s.capabilities} capabilit
                {s.capabilities === 1 ? "y" : "ies"}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-2">
              <code className="text-muted-foreground text-xs">{s.slug}</code>
              <a
                href={s.url}
                target="_blank"
                rel="noreferrer"
                className="text-muted-foreground inline-flex items-center gap-1 text-xs underline"
              >
                Open in Scrape Weaver <ExternalLink className="size-3" />
              </a>
              <span className="ml-auto">
                {s.linkedId ? (
                  <Link to="/sites/$siteId" params={{ siteId: s.linkedId }}>
                    Linked
                  </Link>
                ) : (
                  <Button disabled={link.isPending} onClick={() => link.mutate(s.id)}>
                    Link
                  </Button>
                )}
              </span>
            </CardContent>
          </Card>
        ))
      )}
    </div>
  );
}
