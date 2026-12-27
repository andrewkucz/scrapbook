import type { Site, SiteConnection } from "@scrapbook/contract";
import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Badge } from "@scrapbook/ui/components/badge";
import { Button, buttonVariants } from "@scrapbook/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ExternalLink, Link2, LogIn, RefreshCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { DeleteButton } from "@/components/confirm-dialog";
import { errorMessage } from "@/lib/errors";
import { connectionStatus } from "@/lib/sites";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/sites/$siteId")({
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(
      orpc.sites.get.queryOptions({ input: { id: params.siteId } }),
    ),
  component: SitePage,
});

/** A website linked from Scrape Weaver (ADR 0038): its logins and capabilities there. */
function SitePage() {
  const { siteId } = Route.useParams();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const { data: site } = useSuspenseQuery(orpc.sites.get.queryOptions({ input: { id: siteId } }));
  const [error, setError] = useState<string | null>(null);

  const unlink = useMutation({
    mutationFn: () => client.sites.unlink({ id: site.id }),
    onMutate: () => setError(null),
    onSuccess: async () => {
      toast.success(`Unlinked ${site.name}`);
      await navigate({ to: "/sites" });
      queryClient.removeQueries({ queryKey: orpc.sites.get.queryKey({ input: { id: siteId } }) });
      await queryClient.invalidateQueries({ queryKey: orpc.sites.key() });
      await queryClient.invalidateQueries({ queryKey: orpc.accounts.key() });
    },
    onError: (e) => setError(errorMessage(e)),
  });

  return (
    <div className="mx-auto grid w-full max-w-5xl content-start gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{site.name}</h1>
        <code className="text-muted-foreground text-sm">{site.provider}</code>
        <span className="ml-auto flex gap-2">
          {site.weaverUrl && (
            <a
              href={site.weaverUrl}
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({ variant: "outline" })}
            >
              <ExternalLink /> Open in Scrape Weaver
            </a>
          )}
          <DeleteButton
            label="Unlink"
            title={`Unlink ${site.name}?`}
            pending={unlink.isPending}
            onConfirm={() => unlink.mutate()}
          >
            Its accounts here are removed too. Scrape Weaver keeps the site and its logins.
            Destinations using it must be changed first.
          </DeleteButton>
        </span>
      </div>
      <p className="text-muted-foreground text-sm">
        {site.domains.join(", ")} · starts at <span className="break-all">{site.startUrl}</span>.
        Its sign-in, logins and capabilities are managed in Scrape Weaver; requests with its
        accounts go through Weaver, only to these domains.
      </p>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>Not unlinked</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {site.weaverError ? (
        <Alert>
          <AlertDescription>{site.weaverError}</AlertDescription>
        </Alert>
      ) : (
        <>
          <ConnectionsCard site={site} />
          <CapabilitiesCard site={site} />
        </>
      )}
    </div>
  );
}

function ConnectionsCard({ site }: { site: Site }) {
  const queryClient = useQueryClient();
  const input = { id: site.id };
  const connections = useQuery(orpc.sites.connections.queryOptions({ input }));
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: orpc.sites.connections.queryKey({ input }) });

  const link = useMutation({
    mutationFn: (c: SiteConnection) =>
      client.accounts.link({ provider: site.provider, connectionId: c.id }),
    onSuccess: async (account) => {
      toast.success(`Linked ${account.label} as an account`);
      await refresh();
      await queryClient.invalidateQueries({ queryKey: orpc.accounts.key() });
      await queryClient.invalidateQueries({ queryKey: orpc.sites.get.queryKey({ input }) });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const check = useMutation({
    mutationFn: (c: SiteConnection) => client.sites.check({ id: site.id, connectionId: c.id }),
    onSuccess: async (c) => {
      toast.message(`${c.label}: ${connectionStatus(c.status).label}`);
      await refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const signIn = useMutation({
    // The sign-in runs in the owner's bridge; it's watched (and helped) on Weaver's page.
    mutationFn: async ({ c, tab }: { c: SiteConnection; tab: Window | null }) => {
      const started = await client.sites.signIn({ id: site.id, connectionId: c.id });
      if (tab) {
        tab.opener = null;
        tab.location.href = started.url;
      } else {
        window.open(started.url, "_blank", "noreferrer");
      }
      return started;
    },
    onSuccess: () => void refresh(),
    onError: (e, { tab }) => {
      tab?.close();
      toast.error(errorMessage(e));
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Logins</CardTitle>
        <CardDescription>
          The site's logins in Scrape Weaver. Link one as an account to use it here; its password
          and session stay in Weaver.
        </CardDescription>
        {site.weaverUrl && (
          <CardAction>
            <a
              href={site.weaverUrl}
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({ size: "sm", variant: "outline" })}
            >
              <ExternalLink /> Add a login
            </a>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="grid gap-2 text-sm">
        {connections.error && (
          <Alert variant="destructive">
            <AlertDescription>{errorMessage(connections.error)}</AlertDescription>
          </Alert>
        )}
        {connections.data?.length === 0 && (
          <p className="text-muted-foreground">No logins yet: add one in Scrape Weaver.</p>
        )}
        <ul className="divide-border grid divide-y">
          {connections.data?.map((c) => {
            const status = connectionStatus(c.status);
            return (
              <li key={c.id} className="flex flex-wrap items-center gap-2 py-2">
                <span className="grid min-w-0">
                  <a href={c.url} target="_blank" rel="noreferrer" className="font-medium">
                    {c.label}
                  </a>
                  <span className="text-muted-foreground truncate text-xs">{c.hint}</span>
                  {c.statusDetail && (
                    <span className="text-muted-foreground text-xs">{c.statusDetail}</span>
                  )}
                </span>
                <Badge variant={status.tone}>{status.label}</Badge>
                {c.session?.expiresAt && (
                  <span className="text-muted-foreground text-xs">
                    until {new Date(c.session.expiresAt).toLocaleString()}
                  </span>
                )}
                <span className="ml-auto flex flex-wrap items-center gap-2">
                  {c.accountId ? (
                    <span className="text-muted-foreground text-xs">
                      Account: <span className="text-foreground">{c.accountLabel}</span>
                    </span>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={link.isPending}
                      onClick={() => link.mutate(c)}
                    >
                      <Link2 /> Link as account
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={check.isPending}
                    onClick={() => check.mutate(c)}
                  >
                    <RefreshCw /> Check
                  </Button>
                  <Button
                    size="sm"
                    disabled={signIn.isPending}
                    // Opened now, while it's still a click, so it isn't blocked as a pop-up.
                    onClick={() => signIn.mutate({ c, tab: window.open("", "_blank") })}
                  >
                    <LogIn /> Sign in
                  </Button>
                </span>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

function CapabilitiesCard({ site }: { site: Site }) {
  const capabilities = useQuery(orpc.sites.capabilities.queryOptions({ input: { id: site.id } }));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Capabilities</CardTitle>
        <CardDescription>
          What can be done on the site, recorded and tested in Scrape Weaver. Destinations and
          triggers call them by action id; importers and lookups use the read ones.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2 text-sm">
        {capabilities.error && (
          <Alert variant="destructive">
            <AlertDescription>{errorMessage(capabilities.error)}</AlertDescription>
          </Alert>
        )}
        {capabilities.data?.length === 0 && (
          <p className="text-muted-foreground">
            No active capability yet: record and activate one in Scrape Weaver.
          </p>
        )}
        {!!capabilities.data?.length && (
          <div className="border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Action id</TableHead>
                  <TableHead>Effect</TableHead>
                  <TableHead>Runs</TableHead>
                  <TableHead>Health</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {capabilities.data.map((c) => (
                  <TableRow key={c.key}>
                    <TableCell>
                      <span className="font-medium">{c.name}</span>
                      {c.description && (
                        <span className="text-muted-foreground block text-xs">{c.description}</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <code className="text-xs">{c.actionId}</code>
                    </TableCell>
                    <TableCell>
                      <Badge variant={c.effect === "read" ? "secondary" : "outline"}>
                        {c.effect}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground text-xs">
                      {c.kind === "browser" ? "in the bridge" : "over HTTP"} · v{c.version}
                    </TableCell>
                    <TableCell>
                      {c.health === "ok" ? (
                        <Badge variant="secondary">ok</Badge>
                      ) : (
                        <Badge variant="destructive" title={c.healthError ?? undefined}>
                          degraded
                        </Badge>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
