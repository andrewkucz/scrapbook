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
import { ExternalLink, LogIn, Plus, RefreshCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { DeleteButton } from "@/components/confirm-dialog";
import { WeaverProblemText, useWeaverProblem } from "@/components/weaver-ready";
import { pollConnect, useWeaverSession } from "@/components/weaver-session";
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

/** A website from Scrape Weaver (ADRs 0038, 0039): its logins and capabilities there. */
function SitePage() {
  const { siteId } = Route.useParams();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const { data: site } = useSuspenseQuery(orpc.sites.get.queryOptions({ input: { id: siteId } }));
  const problem = useWeaverProblem();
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
            Its accounts here are removed too, and this workspace stops being able to use its
            logins. Scrape Weaver keeps the site and its logins. Destinations using it must be
            changed first.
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
      {problem ? (
        <Alert>
          <AlertDescription>
            <WeaverProblemText problem={problem} />
          </AlertDescription>
        </Alert>
      ) : (
        site.weaverError && (
          <Alert>
            <AlertDescription>{site.weaverError}</AlertDescription>
          </Alert>
        )
      )}
      {/* Kept with the alert: a site whose logins aren't shared any more is fixed from here. */}
      <ConnectionsCard site={site} />
      {!site.weaverError && <CapabilitiesCard site={site} />}
    </div>
  );
}

function ConnectionsCard({ site }: { site: Site }) {
  const queryClient = useQueryClient();
  const weaver = useWeaverSession();
  // Weaver not set up or not connected: the page says so, and nothing here asks it.
  const off = useWeaverProblem() !== null;
  const input = { id: site.id };
  const connections = useQuery({
    ...orpc.sites.connections.queryOptions({ input }),
    enabled: !off,
  });
  const accounts = useQuery(
    orpc.accounts.list.queryOptions({ input: { provider: site.provider } }),
  );
  // Accounts here whose login Weaver doesn't list (removed there, or not shared any more).
  const listed = new Set(connections.data?.map((c) => c.id));
  const unshared = (accounts.data ?? []).filter(
    (a) =>
      a.connection &&
      (a.credentialType === "removed" || (connections.data && !listed.has(a.connection.id))),
  );
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: orpc.sites.connections.queryKey({ input }) });
    await queryClient.invalidateQueries({ queryKey: orpc.accounts.key() });
    await queryClient.invalidateQueries({ queryKey: orpc.sites.get.queryKey({ input }) });
  };

  // Adding a login, or signing in again, happens on Scrape Weaver's page (ADR 0039).
  const add = useMutation({
    mutationFn: () =>
      weaver.start(
        () => client.accounts.connect({ kind: "site", siteId: site.id }),
        pollConnect,
        refresh,
      ),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const signIn = useMutation({
    mutationFn: (accountId: string) =>
      weaver.start(
        () => client.accounts.connect({ kind: "repair", accountId }),
        pollConnect,
        refresh,
      ),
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

  return (
    <Card>
      <CardHeader>
        <CardTitle>Logins</CardTitle>
        <CardDescription>
          The site's logins this workspace may use. Each is an account here; its password and
          session stay in Scrape Weaver.
        </CardDescription>
        <CardAction>
          <Button
            size="sm"
            variant="outline"
            disabled={off || add.isPending}
            onClick={() => add.mutate()}
          >
            <Plus /> Add a login
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-2 text-sm">
        {connections.error && (
          <Alert variant="destructive">
            <AlertDescription>{errorMessage(connections.error)}</AlertDescription>
          </Alert>
        )}
        {off && unshared.length === 0 && (
          <p className="text-muted-foreground">
            Its logins are listed from Scrape Weaver, once this workspace can use it.
          </p>
        )}
        {connections.data?.length === 0 && unshared.length === 0 && (
          <p className="text-muted-foreground">No logins shared with this workspace yet.</p>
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
                    <span className="text-muted-foreground text-xs">Not an account here</span>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={check.isPending}
                    onClick={() => check.mutate(c)}
                  >
                    <RefreshCw /> Check
                  </Button>
                  {c.accountId && (
                    <Button
                      size="sm"
                      disabled={off || signIn.isPending}
                      onClick={() => signIn.mutate(c.accountId!)}
                    >
                      <LogIn /> Sign in
                    </Button>
                  )}
                </span>
              </li>
            );
          })}
          {unshared.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2 py-2">
              <span className="grid min-w-0">
                <span className="font-medium">{a.label}</span>
                <span className="text-muted-foreground text-xs">
                  {a.credentialType === "removed"
                    ? "Removed in Scrape Weaver, or not shared with this workspace any more."
                    : "Not shared with this workspace any more."}
                </span>
              </span>
              <Badge variant="destructive">Removed in Scrape Weaver</Badge>
              <span className="ml-auto">
                <Button size="sm" disabled={off || add.isPending} onClick={() => add.mutate()}>
                  <LogIn /> Connect again
                </Button>
              </span>
            </li>
          ))}
        </ul>
      </CardContent>
      {weaver.dialog}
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
