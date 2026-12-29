import type { Account, Connector } from "@scrapbook/contract";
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
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Pencil, Plus, RefreshCw, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { AccountDialog } from "@/components/account-dialog";
import { ActionList } from "@/components/action-list";
import { DeleteButton } from "@/components/confirm-dialog";
import { ConnectorForm } from "@/components/connector-form";
import { HealthBadge } from "@/components/integration-badges";
import { RunsTable } from "@/components/runs-table";
import { useWeaverProblem } from "@/components/weaver-ready";
import { pollConnect, useWeaverSession } from "@/components/weaver-session";
import { SIGNATURE_HEADERS, WEBHOOK_HEADERS, webhookActionId } from "@/lib/automation";
import { errorMessage } from "@/lib/errors";
import { formatDuration, isPending, pollWhilePending } from "@/lib/integrations";
import { client, orpc } from "@/utils/orpc";

const RECENT_RUNS = 10;

export const Route = createFileRoute("/_auth/connectors/$connectorId")({
  loader: async ({ context, params }) => {
    const connector = await context.queryClient.ensureQueryData(
      orpc.connectors.get.queryOptions({ input: { id: params.connectorId } }),
    );
    await Promise.all([
      context.queryClient.ensureQueryData(
        orpc.accounts.list.queryOptions({ input: { provider: connector.provider } }),
      ),
      context.queryClient.ensureQueryData(
        orpc.runs.list.queryOptions({
          input: { provider: connector.provider, limit: RECENT_RUNS, offset: 0 },
        }),
      ),
    ]);
  },
  component: ConnectorPage,
});

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "never");

function ConnectorPage() {
  const { connectorId } = Route.useParams();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const { data: connector } = useSuspenseQuery(
    orpc.connectors.get.queryOptions({ input: { id: connectorId } }),
  );
  const [editing, setEditing] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const reload = useMutation({
    mutationFn: () => client.connectors.reload({ id: connectorId }),
    onSuccess: async (saved) => {
      queryClient.setQueryData(orpc.connectors.get.queryKey({ input: { id: saved.id } }), saved);
      await queryClient.invalidateQueries({ queryKey: orpc.connectors.key() });
      if (saved.specError) toast.warning("Reload failed; the cached spec is still in use");
      else toast.success(`Reloaded: ${saved.actionCount} actions`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const remove = useMutation({
    mutationFn: () => client.connectors.delete({ id: connectorId }),
    onMutate: () => setDeleteError(null),
    onSuccess: async () => {
      toast.success(`Deleted ${connector.name}`);
      await navigate({ to: "/connectors" });
      queryClient.removeQueries({
        queryKey: orpc.connectors.get.queryKey({ input: { id: connectorId } }),
      });
      await queryClient.invalidateQueries({ queryKey: orpc.connectors.key() });
    },
    onError: (e) => setDeleteError(errorMessage(e)),
  });

  return (
    <div className="mx-auto grid w-full max-w-5xl content-start gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{connector.name}</h1>
        <code className="text-muted-foreground text-sm">{connector.provider}</code>
        <HealthBadge status={connector.health.status} />
        <span className="ml-auto flex gap-2">
          <Button variant="outline" onClick={() => setEditing((e) => !e)}>
            <Pencil /> {editing ? "Close editor" : "Edit"}
          </Button>
          <DeleteButton
            title={`Delete ${connector.name}?`}
            pending={remove.isPending}
            onConfirm={() => remove.mutate()}
          >
            Its accounts stay. Destinations using it must be deleted first.
          </DeleteButton>
        </span>
      </div>
      {deleteError && (
        <Alert variant="destructive">
          <AlertTitle>Not deleted</AlertTitle>
          <AlertDescription>{deleteError}</AlertDescription>
        </Alert>
      )}

      {editing && (
        <Card>
          <CardHeader>
            <CardTitle>Edit app</CardTitle>
          </CardHeader>
          <CardContent>
            <ConnectorForm
              key={connector.updatedAt}
              connector={connector}
              onDone={() => setEditing(false)}
            />
          </CardContent>
        </Card>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {connector.kind === "webhook" ? (
          <WebhookCard connector={connector} onEdit={() => setEditing(true)} />
        ) : (
          <SpecCard
            connector={connector}
            reload={() => reload.mutate()}
            reloading={reload.isPending}
          />
        )}
        <HealthCard connector={connector} />
      </div>

      <RecentRuns connector={connector} />
      <AccountsCard connector={connector} />

      <ActionsCard connector={connector} />
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

function SpecCard({
  connector,
  reload,
  reloading,
}: {
  connector: Connector;
  reload: () => void;
  reloading: boolean;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Spec</CardTitle>
        {connector.specUrl && (
          <CardAction>
            <Button size="sm" variant="outline" onClick={reload} disabled={reloading}>
              <RefreshCw className={reloading ? "animate-spin" : undefined} /> Reload
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        {connector.specError && (
          <Alert>
            <TriangleAlert className="text-amber-500" />
            <AlertTitle>The last reload failed</AlertTitle>
            <AlertDescription>
              {connector.specError}. The cached spec is still in use.
            </AlertDescription>
          </Alert>
        )}
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <Fact label="Title">
            {connector.specTitle ?? "Untitled"}{" "}
            {connector.specVersion && (
              <span className="text-muted-foreground">{connector.specVersion}</span>
            )}
          </Fact>
          <Fact label="Source">
            {connector.specUrl ? (
              <a
                href={connector.specUrl}
                target="_blank"
                rel="noreferrer"
                className="hover:underline"
              >
                {connector.specUrl}
              </a>
            ) : (
              <span className="text-muted-foreground">Pasted</span>
            )}
          </Fact>
          <Fact label="Loaded">{when(connector.specLoadedAt)}</Fact>
          <Fact label="Base URL">
            {connector.effectiveBaseUrl ?? <span className="text-destructive">None</span>}
            {connector.baseUrl && (
              <Badge variant="outline" className="ml-2">
                override
              </Badge>
            )}
          </Fact>
          <Fact label="Actions">{connector.actionCount}</Fact>
        </dl>
      </CardContent>
    </Card>
  );
}

/** A webhook connector: where it POSTs, its one action, and what each request carries. */
function WebhookCard({ connector, onEdit }: { connector: Connector; onEdit: () => void }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Webhook</CardTitle>
        <CardAction>
          <Button size="sm" variant="outline" onClick={onEdit}>
            <Pencil /> Change URL
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <Fact label="URL">
            {connector.webhookUrl ? (
              <code className="text-xs break-all">{connector.webhookUrl}</code>
            ) : (
              <span className="text-destructive">None</span>
            )}
          </Fact>
          <Fact label="Action">
            <code className="text-xs">{webhookActionId(connector.provider)}</code>
          </Fact>
        </dl>
        <div className="text-muted-foreground grid gap-1 text-xs">
          <p>
            Each send POSTs the destination's mapping output as the JSON body, with these headers:
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            {WEBHOOK_HEADERS.map((h) => (
              <div key={h.name} className="contents">
                <dt>
                  <code className="text-foreground">{h.name}</code>
                </dt>
                <dd>{h.help}</dd>
              </div>
            ))}
          </dl>
          <p>
            With an HMAC account, it also sends{" "}
            {SIGNATURE_HEADERS.map((h, i) => (
              <span key={h.name}>
                {i > 0 && " and "}
                <code className="text-foreground">{h.name}</code>
              </span>
            ))}
            . A bearer token or API-key header works too. Failed sends retry and show in the send
            log.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

function HealthCard({ connector }: { connector: Connector }) {
  const h = connector.health;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Health <HealthBadge status={h.status} />
        </CardTitle>
        <CardDescription>Sends to this app's actions over the last 7 days.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        <div className="grid grid-cols-3 gap-2 text-center">
          <Stat label="Succeeded" value={h.succeeded} />
          <Stat label="Failed" value={h.failed} tone={h.failed ? "text-destructive" : undefined} />
          <Stat label="Pending" value={h.pending} />
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <Fact label="Last success">{when(h.lastSuccessAt)}</Fact>
          <Fact label="Last failure">{when(h.lastFailureAt)}</Fact>
          <Fact label="Avg duration">{formatDuration(h.avgDurationMs)}</Fact>
          {h.lastError && (
            <Fact label="Last error">
              <span className="text-destructive">{h.lastError}</span>
            </Fact>
          )}
        </dl>
      </CardContent>
    </Card>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="bg-muted/50 grid p-2">
      <span className={`text-xl font-semibold tabular-nums ${tone ?? ""}`}>{value}</span>
      <span className="text-muted-foreground text-xs">{label}</span>
    </div>
  );
}

function RecentRuns({ connector }: { connector: Connector }) {
  const queryClient = useQueryClient();
  const runs = useQuery({
    ...orpc.runs.list.queryOptions({
      input: { provider: connector.provider, limit: RECENT_RUNS, offset: 0 },
    }),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => pollWhilePending(q.state.data?.items),
  });
  // Health counts change as runs finish: refresh them when the last pending run is done.
  const pending = !!runs.data?.items.some((r) => isPending(r.status));
  const wasPending = useRef(pending);
  useEffect(() => {
    if (wasPending.current && !pending) {
      void queryClient.invalidateQueries({
        queryKey: orpc.connectors.get.queryKey({ input: { id: connector.id } }),
      });
    }
    wasPending.current = pending;
  }, [pending, queryClient, connector.id]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent sends</CardTitle>
        <CardAction>
          <Link
            to="/runs"
            search={{ provider: connector.provider }}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            All {runs.data?.total ?? ""} sends
          </Link>
        </CardAction>
      </CardHeader>
      <CardContent className="px-0">
        <RunsTable runs={runs.data?.items} empty="No sends yet. Send something to a destination." />
      </CardContent>
    </Card>
  );
}

function AccountsCard({ connector }: { connector: Connector }) {
  const queryClient = useQueryClient();
  const accounts = useQuery(
    orpc.accounts.list.queryOptions({ input: { provider: connector.provider } }),
  );
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Account | null>(null);
  const [error, setError] = useState<string | null>(null);
  const weaver = useWeaverSession();
  const weaverOff = useWeaverProblem() !== null;
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.accounts.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.connectors.key() }),
    ]);
  // Authorize an OAuth account again, or connect a removed one again, on Weaver's page.
  const reconnect = useMutation({
    mutationFn: (account: Account) =>
      weaver.start(
        () => client.accounts.connect({ kind: "repair", accountId: account.id }),
        pollConnect,
        refresh,
      ),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const remove = useMutation({
    mutationFn: (account: Account) => client.accounts.delete({ id: account.id }),
    onMutate: () => setError(null),
    onSuccess: async (_r, account) => {
      toast.success(`Deleted ${account.label}`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.accounts.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.connectors.key() }),
      ]);
    },
    onError: (e) => setError(errorMessage(e)),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Accounts</CardTitle>
        <CardDescription>
          Credentials for <code>{connector.provider}</code>, stored encrypted. Only a hint is ever
          shown.
        </CardDescription>
        <CardAction>
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus /> Add account
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-2 text-sm">
        {error && (
          <Alert variant="destructive">
            <AlertTitle>Not deleted</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {accounts.data?.length === 0 && (
          <p className="text-muted-foreground">
            {connector.kind === "webhook"
              ? "No accounts yet. Requests go unsigned; add an HMAC signing secret so the receiver can tell they came from here."
              : "No accounts yet. Actions run without credentials."}
          </p>
        )}
        <ul className="divide-border grid divide-y">
          {accounts.data?.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2 py-2">
              <span className="grid min-w-0">
                <span className="font-medium">{a.label}</span>
                <span className="text-muted-foreground truncate font-mono text-xs">{a.hint}</span>
              </span>
              <Badge
                variant={
                  a.credentialType === "retired" || a.credentialType === "removed"
                    ? "destructive"
                    : "secondary"
                }
              >
                {credentialLabel(a)}
              </Badge>
              {a.expiresAt && (
                <span className="text-muted-foreground text-xs">
                  expires {new Date(a.expiresAt).toLocaleString()}
                </span>
              )}
              <span className="text-muted-foreground ml-auto text-xs">
                {a.destinationCount} destination{a.destinationCount === 1 ? "" : "s"}
              </span>
              {a.connection && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={weaverOff || reconnect.isPending}
                  title={
                    weaverOff ? "Scrape Weaver isn't available: see Workspace settings" : undefined
                  }
                  onClick={() => reconnect.mutate(a)}
                >
                  {a.credentialType === "removed" ? "Connect again" : "Reconnect"}
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => setEditing(a)}>
                Edit
              </Button>
              <DeleteButton
                title={`Delete ${a.label}?`}
                pending={remove.isPending}
                onConfirm={() => remove.mutate(a)}
              >
                {a.connection
                  ? "It's unlinked here and no longer shared with this workspace; Scrape Weaver keeps the connection. Destinations using this account must be changed first."
                  : "The stored credential is deleted. Destinations using this account must be changed first."}
              </DeleteButton>
            </li>
          ))}
        </ul>
      </CardContent>
      {weaver.dialog}
      <AccountDialog connector={connector} open={adding} onOpenChange={setAdding} />
      {editing && (
        <AccountDialog
          key={editing.id}
          connector={connector}
          account={editing}
          open
          onOpenChange={(o) => !o && setEditing(null)}
        />
      )}
    </Card>
  );
}

/** What kind of credential an account holds; Weaver accounts say they live there (ADR 0038). */
function credentialLabel(a: Account): string {
  if (a.credentialType === "weaver") {
    return a.connection?.kind === "oauth" ? "OAuth · Scrape Weaver" : "login · Scrape Weaver";
  }
  if (a.credentialType === "removed") return "removed in Scrape Weaver";
  if (a.credentialType === "retired") return "retired: connect again";
  return a.credentialType;
}

function ActionsCard({ connector }: { connector: Connector }) {
  // Edits and reloads invalidate `orpc.connectors.key()`, which covers this query too.
  const actions = useQuery(orpc.connectors.actions.queryOptions({ input: { id: connector.id } }));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Actions</CardTitle>
        <CardDescription>
          {connector.kind === "webhook"
            ? "A webhook has one action. Its input is whatever JSON the destination's mapping builds."
            : "Each operation in the spec is an action. Expand one to see its input."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {actions.isPending ? (
          <p className="text-muted-foreground text-sm">Loading…</p>
        ) : actions.isError ? (
          <p className="text-destructive text-sm">{errorMessage(actions.error)}</p>
        ) : (
          <ActionList
            actions={actions.data}
            maxHeight="36rem"
            extra={(a) => (
              <Link
                to="/destinations/new"
                search={{ actionId: a.id }}
                className={buttonVariants({ size: "xs" })}
              >
                <Plus /> Create destination
              </Link>
            )}
          />
        )}
      </CardContent>
    </Card>
  );
}
