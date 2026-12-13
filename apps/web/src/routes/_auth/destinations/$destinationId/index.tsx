import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Badge } from "@scrapbook/ui/components/badge";
import { buttonVariants } from "@scrapbook/ui/components/button";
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
import { Pencil } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";

import { DeleteButton } from "@/components/confirm-dialog";
import { EffectBadge, HttpMethod } from "@/components/integration-badges";
import { JsonBlock } from "@/components/json-block";
import { RunsTable } from "@/components/runs-table";
import { SendUrlForm } from "@/components/send-to-destination";
import { errorMessage } from "@/lib/errors";
import { pollWhilePending } from "@/lib/integrations";
import { client, orpc } from "@/utils/orpc";

const RECENT_RUNS = 20;

export const Route = createFileRoute("/_auth/destinations/$destinationId/")({
  loader: ({ context, params }) =>
    Promise.all([
      context.queryClient.ensureQueryData(
        orpc.destinations.get.queryOptions({ input: { id: params.destinationId } }),
      ),
      context.queryClient.ensureQueryData(
        orpc.runs.list.queryOptions({
          input: { destinationId: params.destinationId, limit: RECENT_RUNS, offset: 0 },
        }),
      ),
      context.queryClient.ensureQueryData(orpc.connectors.list.queryOptions()),
    ]),
  component: DestinationPage,
});

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

function DestinationPage() {
  const { destinationId } = Route.useParams();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const { data: d } = useSuspenseQuery(
    orpc.destinations.get.queryOptions({ input: { id: destinationId } }),
  );
  const connectors = useQuery(orpc.connectors.list.queryOptions());
  const connector = connectors.data?.find((c) => c.provider === d.provider);
  const type = useQuery({
    ...orpc.types.get.queryOptions({ input: { id: d.typeId ?? "" } }),
    enabled: !!d.typeId,
  });
  const runs = useQuery({
    ...orpc.runs.list.queryOptions({
      input: { destinationId, limit: RECENT_RUNS, offset: 0 },
    }),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => pollWhilePending(q.state.data?.items),
  });
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const remove = useMutation({
    mutationFn: () => client.destinations.delete({ id: destinationId }),
    onMutate: () => setDeleteError(null),
    onSuccess: async () => {
      toast.success(`Deleted ${d.name}`);
      await navigate({ to: "/destinations" });
      queryClient.removeQueries({
        queryKey: orpc.destinations.get.queryKey({ input: { id: destinationId } }),
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.destinations.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.connectors.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.accounts.key() }),
      ]);
    },
    onError: (e) => setDeleteError(errorMessage(e)),
  });

  return (
    <div className="mx-auto grid w-full max-w-5xl content-start gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{d.name}</h1>
        {d.action && <EffectBadge effect={d.action.effect} />}
        <span className="ml-auto flex gap-2">
          <Link
            to="/destinations/$destinationId/edit"
            params={{ destinationId }}
            className={buttonVariants({ variant: "outline" })}
          >
            <Pencil /> Edit
          </Link>
          <DeleteButton
            title={`Delete ${d.name}?`}
            pending={remove.isPending}
            onConfirm={() => remove.mutate()}
          >
            Its runs stay in the job log.
          </DeleteButton>
        </span>
      </div>
      {deleteError && (
        <Alert variant="destructive">
          <AlertTitle>Not deleted</AlertTitle>
          <AlertDescription>{deleteError}</AlertDescription>
        </Alert>
      )}
      {!d.action && (
        <Alert variant="destructive">
          <AlertTitle>The action is missing</AlertTitle>
          <AlertDescription>
            No connector offers <code>{d.actionId}</code> any more. Edit the destination to pick
            another action.
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Configuration</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <Fact label="Action">
                {d.action ? (
                  <span className="grid">
                    <span className="flex items-center gap-2">
                      {d.action.http && <HttpMethod method={d.action.http.method} />}
                      <code className="text-xs">{d.action.http?.path}</code>
                    </span>
                    <span>{d.action.title}</span>
                  </span>
                ) : null}
                <code className="text-muted-foreground text-xs">{d.actionId}</code>
              </Fact>
              <Fact label="Connector">
                {connector ? (
                  <Link
                    to="/connectors/$connectorId"
                    params={{ connectorId: connector.id }}
                    className="hover:underline"
                  >
                    {connector.name}
                  </Link>
                ) : (
                  <code>{d.provider}</code>
                )}
              </Fact>
              <Fact label="Account">
                {d.accountLabel ?? <span className="text-muted-foreground">None</span>}
              </Fact>
              <Fact label="Offered on">
                {d.typeId ? (
                  type.data ? (
                    <Link
                      to="/types/$typeId"
                      params={{ typeId: d.typeId }}
                      className="hover:underline"
                    >
                      {type.data.icon} {type.data.name}
                    </Link>
                  ) : (
                    "…"
                  )
                ) : (
                  <span className="text-muted-foreground">Records of any type</span>
                )}
              </Fact>
              <Fact label="Approval">
                {d.requireApproval ? (
                  <Badge variant="outline">required for automatic sends</Badge>
                ) : (
                  <span className="text-muted-foreground">Not required</span>
                )}
              </Fact>
              <Fact label="Updated">{new Date(d.updatedAt).toLocaleString()}</Fact>
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Send a URL</CardTitle>
            <CardDescription>
              Runs as a job. To send a record (or copy its request as curl), use "Send to…" on the
              record's page.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {d.action ? (
              <SendUrlForm destinationId={destinationId} withCurl />
            ) : (
              <p className="text-muted-foreground text-sm">Fix the action first.</p>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Mapping</CardTitle>
          </CardHeader>
          <CardContent>
            <JsonBlock value={d.mapping} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Result mapping</CardTitle>
          </CardHeader>
          <CardContent>
            {d.resultMap ? (
              <JsonBlock value={d.resultMap} />
            ) : (
              <p className="text-muted-foreground text-sm">
                Default: <code>output.id</code>
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Recent runs</CardTitle>
          <CardAction>
            <Link
              to="/runs"
              search={{ destinationId }}
              className={buttonVariants({ variant: "ghost", size: "sm" })}
            >
              All {runs.data?.total ?? ""} runs
            </Link>
          </CardAction>
        </CardHeader>
        <CardContent className="px-0">
          <RunsTable runs={runs.data?.items} hide={["destination"]} />
        </CardContent>
      </Card>
    </div>
  );
}
