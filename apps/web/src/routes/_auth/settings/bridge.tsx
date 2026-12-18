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

import { CopyButton } from "@/components/agent-tokens";
import {
  BridgeInstructions,
  BridgeStatusLine,
  BridgeTokensTable,
  CreateBridgeTokenDialog,
  TryBridge,
  useBridgeStatus,
} from "@/components/bridge";
import { bridgeCommands } from "@/lib/sites";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/settings/bridge")({
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(orpc.bridge.tokens.queryOptions({ input: {} })),
  component: BridgePage,
});

function BridgePage() {
  const { me } = Route.useRouteContext();
  const workspace = me.workspaces.find((w) => w.id === me.currentWorkspaceId);
  if (!workspace) return null;
  // Remount per workspace: a token shown once must not linger after switching.
  return <BridgeSettings key={workspace.id} workspace={workspace} />;
}

function BridgeSettings({ workspace }: { workspace: Workspace }) {
  const tokens = useQuery(orpc.bridge.tokens.queryOptions({ input: {} }));
  const status = useBridgeStatus();
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ token: string; name: string } | null>(null);
  const origin = typeof window === "undefined" ? "" : window.location.origin;

  return (
    <div className="mx-auto grid w-full max-w-3xl content-start gap-4 p-4">
      <div className="grid gap-1">
        <h1 className="text-2xl font-semibold">Bridge</h1>
        <p className="text-muted-foreground text-sm">
          The bridge runs a browser on your computer for <strong>{workspace.name}</strong>. It's how{" "}
          <Link to="/sites" className="underline underline-offset-2">
            sites
          </Link>{" "}
          are inspected and signed in to: you can watch it work and take over for codes and
          CAPTCHAs. The sessions it captures then let importers, enrichers and destinations reach
          what's behind the sign-in, from the server.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Status</CardTitle>
        </CardHeader>
        <CardContent>
          <BridgeStatusLine status={status.data} />
        </CardContent>
      </Card>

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
            <span>
              On the computer whose browser should sign in, run this and paste the token when it
              asks. Then start the bridge with <code>{bridgeCommands(origin).start}</code>.
            </span>
            <div className="flex items-start gap-2">
              <code className="bg-muted min-w-0 flex-1 p-2 text-xs break-all">
                {bridgeCommands(origin).pair}
              </code>
              <CopyButton text={bridgeCommands(origin).pair} what="the command" />
            </div>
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
            Only a hash is stored. Revoking a token disconnects its bridge at once.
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
            <BridgeTokensTable tokens={tokens.data ?? []} />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Start the bridge</CardTitle>
        </CardHeader>
        <CardContent>
          <BridgeInstructions />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Try it</CardTitle>
          <CardDescription>
            Opens a page in the bridge's browser, looks for a way to sign in, and closes it.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <TryBridge connected={!!status.data?.connected} />
        </CardContent>
      </Card>

      <CreateBridgeTokenDialog
        open={creating}
        onOpenChange={setCreating}
        onCreated={(token, item) => setCreated({ token, name: item.name })}
      />
    </div>
  );
}
