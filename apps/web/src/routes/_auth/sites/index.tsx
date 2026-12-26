import { buttonVariants } from "@scrapbook/ui/components/button";
import { Badge } from "@scrapbook/ui/components/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@scrapbook/ui/components/empty";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Plus } from "lucide-react";

import { BridgeStatusLine, useBridgeStatus } from "@/components/bridge";
import { lastUsedLabel } from "@/lib/agents";
import { runTone } from "@/lib/sites";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/sites/")({
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(orpc.sites.list.queryOptions({ input: {} })),
  component: SitesIndex,
});

function SitesIndex() {
  const navigate = Route.useNavigate();
  const { data: sites } = useSuspenseQuery(orpc.sites.list.queryOptions({ input: {} }));
  const bridge = useBridgeStatus();

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Websites</h1>
        <Link to="/sites/new" className={buttonVariants()}>
          <Plus /> Add website
        </Link>
      </div>
      <p className="text-muted-foreground text-sm">
        Websites you sign in to, for pages with no API. Scrapbook works out how to sign in (from the
        page, with AI's help), signs your accounts in through the{" "}
        <Link to="/settings/bridge" className="underline underline-offset-2">
          bridge
        </Link>{" "}
        on your computer, and keeps the sessions. Imports, lookups and destinations then use a
        website account like any other, to reach what's behind the sign-in.
      </p>
      <BridgeStatusLine status={bridge.data} />
      {sites.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No websites yet</EmptyTitle>
            <EmptyDescription>
              <Link to="/sites/new">Add one</Link> with the page you'd start from.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Domains</TableHead>
                <TableHead>Sign-in</TableHead>
                <TableHead>Capabilities</TableHead>
                <TableHead className="text-right">Accounts</TableHead>
                <TableHead>Sessions</TableHead>
                <TableHead>Last run</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sites.map((s) => (
                <TableRow
                  key={s.id}
                  className="cursor-pointer"
                  onClick={() => void navigate({ to: "/sites/$siteId", params: { siteId: s.id } })}
                >
                  <TableCell className="font-medium">
                    <Link
                      to="/sites/$siteId"
                      params={{ siteId: s.id }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {s.name}
                    </Link>
                  </TableCell>
                  <TableCell className="text-muted-foreground max-w-64 truncate">
                    {s.domains.join(", ")}
                  </TableCell>
                  <TableCell>
                    {s.activeVersion ? (
                      <Badge>v{s.activeVersion.version}</Badge>
                    ) : s.versionCount ? (
                      <Badge variant="outline">untested</Badge>
                    ) : (
                      <Badge variant="secondary">none</Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-sm">
                    {s.capabilities.active > 0 ? (
                      <span>
                        {s.capabilities.active} active
                        {s.capabilities.degraded > 0 && (
                          <span className="text-destructive">
                            {" "}
                            · {s.capabilities.degraded} degraded
                          </span>
                        )}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{s.accountCount}</TableCell>
                  <TableCell className="text-sm">
                    {s.sessions.authenticated > 0 && (
                      <span>{s.sessions.authenticated} signed in </span>
                    )}
                    {s.sessions.expired > 0 && (
                      <span className="text-amber-600">{s.sessions.expired} expired </span>
                    )}
                    {s.sessions.error > 0 && (
                      <span className="text-destructive">{s.sessions.error} failing</span>
                    )}
                    {s.sessions.authenticated + s.sessions.expired + s.sessions.error === 0 && (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell>
                    {s.lastRun ? (
                      <span className="flex items-center gap-2">
                        <Badge variant={runTone(s.lastRun.status)}>{s.lastRun.status}</Badge>
                        <span className="text-muted-foreground text-xs">
                          {lastUsedLabel(s.lastRun.createdAt)}
                        </span>
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
