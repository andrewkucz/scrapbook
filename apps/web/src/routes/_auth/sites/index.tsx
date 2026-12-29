import { Alert, AlertDescription } from "@scrapbook/ui/components/alert";
import { Badge } from "@scrapbook/ui/components/badge";
import { buttonVariants } from "@scrapbook/ui/components/button";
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

import { WeaverProblemText, useWeaverProblem } from "@/components/weaver-ready";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/sites/")({
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(orpc.sites.list.queryOptions({ input: {} })),
  component: SitesIndex,
});

/** Websites from Scrape Weaver (ADRs 0038, 0039). */
function SitesIndex() {
  const navigate = Route.useNavigate();
  const { data: sites } = useSuspenseQuery(orpc.sites.list.queryOptions({ input: {} }));
  const problem = useWeaverProblem();
  // The same problem on every row (Weaver not set up or unreachable) is shown once.
  const shared = sites.length > 0 && sites.every((s) => s.weaverError === sites[0]!.weaverError);
  const sharedError = shared ? sites[0]!.weaverError : null;

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Websites</h1>
        <Link to="/sites/new" className={buttonVariants()}>
          <Plus /> Add website
        </Link>
      </div>
      <p className="text-muted-foreground text-sm">
        Websites with no API, from Scrape Weaver. Weaver keeps how to sign in, your logins and their
        sessions, and the capabilities that read or change things there. Add a site, in Weaver, to
        use its capabilities in destinations, imports and lookups, and the logins you share as
        accounts. Passwords and sessions stay in Weaver.
      </p>
      {/* Weaver not set up or not connected says so even before any site is linked. */}
      {problem ? (
        <Alert>
          <AlertDescription>
            <WeaverProblemText problem={problem} />
          </AlertDescription>
        </Alert>
      ) : (
        sharedError && (
          <Alert>
            <AlertDescription>{sharedError}</AlertDescription>
          </Alert>
        )
      )}
      {sites.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No websites yet</EmptyTitle>
            <EmptyDescription>
              <Link to="/sites/new">Add one</Link> from Scrape Weaver.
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
                <TableHead>Logins</TableHead>
                <TableHead className="text-right">Accounts</TableHead>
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
                    <code className="text-muted-foreground ml-2 text-xs">{s.provider}</code>
                  </TableCell>
                  <TableCell className="text-muted-foreground max-w-64 truncate">
                    {s.domains.join(", ")}
                  </TableCell>
                  {s.live ? (
                    <>
                      <TableCell>
                        {s.live.signIn ? (
                          <Badge>v{s.live.signIn.version}</Badge>
                        ) : (
                          <Badge variant="secondary">none</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-sm">
                        {s.live.capabilities > 0 ? (
                          <span>
                            {s.live.capabilities} active
                            {s.live.degraded > 0 && (
                              <span className="text-destructive">
                                {" "}
                                · {s.live.degraded} degraded
                              </span>
                            )}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="text-sm">
                        {s.live.connections.total === 0 ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <span>
                            {s.live.connections.ready} of {s.live.connections.total} signed in
                            {s.live.connections.expired > 0 && (
                              <span className="text-amber-600">
                                {" "}
                                · {s.live.connections.expired} expired
                              </span>
                            )}
                          </span>
                        )}
                      </TableCell>
                    </>
                  ) : (
                    <TableCell colSpan={3} className="text-muted-foreground text-sm">
                      {shared ? "—" : s.weaverError}
                    </TableCell>
                  )}
                  <TableCell className="text-right tabular-nums">{s.accountCount}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
