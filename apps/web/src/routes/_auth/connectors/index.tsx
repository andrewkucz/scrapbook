import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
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
import { Plus, TriangleAlert, Webhook } from "lucide-react";

import { Term } from "@/components/help";
import { HealthBadge } from "@/components/integration-badges";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/connectors/")({
  // Set by the OAuth callback when connecting an account failed.
  validateSearch: (s: Record<string, unknown>): { oauthError?: string } => ({
    oauthError: typeof s.oauthError === "string" && s.oauthError ? s.oauthError : undefined,
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(orpc.connectors.list.queryOptions()),
  component: ConnectorsIndex,
});

/** The host a webhook posts to; the path may hold a token, so it isn't shown in the list. */
function webhookHost(url: string | null): string {
  if (!url) return "no URL";
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function ConnectorsIndex() {
  const { oauthError } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { data: connectors } = useSuspenseQuery(orpc.connectors.list.queryOptions());

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Apps</h1>
        <Link to="/connectors/new" className={buttonVariants()}>
          <Plus /> Add app
        </Link>
      </div>
      <p className="text-muted-foreground text-sm">
        An app is another service the hub can call: its OpenAPI spec becomes actions, or it's a
        webhook (e.g. n8n) that gets JSON. Add accounts to hold its credentials, then point{" "}
        <Term id="destination">destinations</Term> at its actions.
      </p>
      {oauthError && (
        <Alert variant="destructive">
          <AlertTitle>Couldn't connect the account</AlertTitle>
          <AlertDescription>{oauthError}</AlertDescription>
        </Alert>
      )}
      {connectors.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No apps yet</EmptyTitle>
            <EmptyDescription>
              Add one from an OpenAPI spec URL or pasted JSON, or a{" "}
              <Link to="/connectors/new" search={{ kind: "webhook" }}>
                webhook
              </Link>
              .
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Key</TableHead>
                <TableHead>Spec or URL</TableHead>
                <TableHead className="text-right">Actions</TableHead>
                <TableHead className="text-right">Accounts</TableHead>
                <TableHead className="text-right">Destinations</TableHead>
                <TableHead>Health</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {connectors.map((c) => (
                <TableRow
                  key={c.id}
                  className="cursor-pointer"
                  onClick={() =>
                    void navigate({ to: "/connectors/$connectorId", params: { connectorId: c.id } })
                  }
                >
                  <TableCell className="font-medium">
                    <Link
                      to="/connectors/$connectorId"
                      params={{ connectorId: c.id }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {c.name}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <code className="text-xs">{c.provider}</code>
                  </TableCell>
                  <TableCell className="max-w-64">
                    {c.kind === "webhook" ? (
                      <span className="flex items-center gap-1" title={c.webhookUrl ?? undefined}>
                        <Webhook className="text-muted-foreground size-3.5 shrink-0" />
                        <span className="text-muted-foreground shrink-0">Webhook</span>
                        <span className="truncate">{webhookHost(c.webhookUrl)}</span>
                      </span>
                    ) : (
                      <span className="flex items-center gap-1">
                        {c.specError && (
                          <TriangleAlert
                            className="size-3.5 shrink-0 text-amber-500"
                            aria-label="Spec failed to reload"
                          />
                        )}
                        <span className="truncate">
                          {c.specTitle ?? "Untitled"}
                          {c.specVersion && (
                            <span className="text-muted-foreground"> {c.specVersion}</span>
                          )}
                        </span>
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{c.actionCount}</TableCell>
                  <TableCell className="text-right tabular-nums">{c.accountCount}</TableCell>
                  <TableCell className="text-right tabular-nums">{c.destinationCount}</TableCell>
                  <TableCell>
                    <HealthBadge status={c.health.status} />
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
