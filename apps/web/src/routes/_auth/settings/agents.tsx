import type { Workspace } from "@scrapbook/contract";
import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { KeyRound, Plus } from "lucide-react";
import { useState } from "react";

import {
  ConnectionInstructions,
  CopyButton,
  CreateTokenDialog,
  TokensTable,
} from "@/components/agent-tokens";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/settings/agents")({
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(orpc.agents.tokens.queryOptions({ input: {} })),
  component: AgentsPage,
});

function AgentsPage() {
  const { me } = Route.useRouteContext();
  const workspace = me.workspaces.find((w) => w.id === me.currentWorkspaceId);
  if (!workspace) return null;
  // Remount per workspace: a token shown once must not linger after switching.
  return <AgentsSettings key={workspace.id} workspace={workspace} />;
}

function AgentsSettings({ workspace }: { workspace: Workspace }) {
  const tokens = useQuery(orpc.agents.tokens.queryOptions({ input: {} }));
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ token: string; name: string } | null>(null);

  return (
    <div className="mx-auto grid w-full max-w-3xl content-start gap-4 p-4">
      <div className="grid gap-1">
        <h1 className="text-2xl font-semibold">Agent access</h1>
        <p className="text-muted-foreground text-sm">
          Let an AI agent use <strong>{workspace.name}</strong> through MCP. A token is bound to
          this workspace and never sees another. Agents only read, unless a token can propose: then
          they can suggest new records and sends, which land in{" "}
          <Link to="/inbox" className="underline underline-offset-2">
            triage
          </Link>{" "}
          and happen only when you accept them.
        </p>
      </div>

      {created && (
        <Alert>
          <KeyRound />
          <AlertTitle>Token for "{created.name}"</AlertTitle>
          <AlertDescription className="grid gap-2">
            <span>Copy it now; it won't be shown again.</span>
            <div className="flex items-start gap-2">
              <code className="bg-muted min-w-0 flex-1 p-2 text-xs break-all">{created.token}</code>
              <CopyButton text={created.token} what="the token" />
            </div>
            <span>The connection details below include it until you leave this page.</span>
            <Button
              size="sm"
              variant="outline"
              className="justify-self-start"
              onClick={() => setCreated(null)}
            >
              Done
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Tokens</CardTitle>
          <CardDescription>
            Only a hash is stored. Revoking a token cuts its agent off at once.
          </CardDescription>
          <CardAction>
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus /> New token
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="px-0">
          {tokens.isError ? (
            <p className="text-destructive px-4 text-sm">{tokens.error.message}</p>
          ) : (
            <TokensTable tokens={tokens.data ?? []} />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Connect an agent</CardTitle>
          <CardDescription>
            Add a server to your MCP client with this URL and header. Start with the{" "}
            <code>list_types</code> tool; it describes every type and its fields.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ConnectionInstructions workspace={workspace} token={created?.token ?? null} />
        </CardContent>
      </Card>

      <CreateTokenDialog
        open={creating}
        onOpenChange={setCreating}
        workspace={workspace}
        onCreated={(token, item) => setCreated({ token, name: item.name })}
      />
    </div>
  );
}
