import { Alert, AlertDescription } from "@scrapbook/ui/components/alert";
import { Badge } from "@scrapbook/ui/components/badge";
import { Button } from "@scrapbook/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { toast } from "sonner";

import { DeleteButton } from "@/components/confirm-dialog";
import { pollPairing, useWeaverSession } from "@/components/weaver-session";
import { errorMessage } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

/**
 * Workspace settings › Scrape Weaver (ADR 0039): connect the workspace to a Scrape Weaver
 * account on Weaver's page, see which account it's connected as, or disconnect it.
 */
export function WeaverConnectionCard() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const status = useQuery(orpc.weaver.status.queryOptions({ input: {} }));
  const session = useWeaverSession();

  const refresh = async () => {
    await queryClient.invalidateQueries();
    await router.invalidate();
  };

  const connect = useMutation({
    mutationFn: () =>
      session.start(
        () => client.weaver.pair({}),
        pollPairing,
        async () => {
          toast.success("Connected to Scrape Weaver");
          await refresh();
        },
      ),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const disconnect = useMutation({
    mutationFn: () => client.weaver.disconnect({}),
    onSuccess: async () => {
      toast.success("Disconnected from Scrape Weaver");
      await refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const data = status.data;
  const grant = data?.grant ?? null;
  const connected = grant?.state === "connected";
  return (
    <Card>
      <CardHeader>
        <CardTitle>Scrape Weaver</CardTitle>
        <CardDescription>
          Websites, their logins and OAuth accounts live in Scrape Weaver. Connect this workspace to
          your Scrape Weaver account; it can then use only the accounts you share with it there.
        </CardDescription>
        {data?.configured && (
          <CardAction>
            {connected ? (
              <DeleteButton
                label="Disconnect"
                title="Disconnect Scrape Weaver?"
                pending={disconnect.isPending}
                onConfirm={() => disconnect.mutate()}
              >
                The workspace's access is revoked in Scrape Weaver. Its websites and accounts stay
                here, but stop working until you connect again and connect them again.
              </DeleteButton>
            ) : (
              <Button disabled={connect.isPending} onClick={() => connect.mutate()}>
                {grant ? "Connect again" : "Connect"}
              </Button>
            )}
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="grid gap-2 text-sm">
        {status.isPending && <p className="text-muted-foreground">Loading…</p>}
        {data && !data.configured && (
          <p className="text-xs text-amber-600 dark:text-amber-500">
            Scrape Weaver isn't set up on this server: set <code>SCRAPE_WEAVER_URL</code>.
          </p>
        )}
        {data?.configured && !grant && (
          <p className="text-muted-foreground">
            Not connected. You'll allow it in Scrape Weaver
            {data.url ? (
              <>
                {" "}
                (<span className="break-all">{data.url}</span>)
              </>
            ) : null}
            , and check the code it shows matches.
          </p>
        )}
        {grant && (
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={connected ? "default" : "destructive"}>
              {connected ? "connected" : "disconnected"}
            </Badge>
            <span>
              {connected ? "Connected as " : "Was connected as "}
              <span className="font-medium">{grant.user}</span>
            </span>
            {grant.access && (
              <span className="text-muted-foreground text-xs">
                {grant.access.connections} shared account
                {grant.access.connections === 1 ? "" : "s"} · up to {grant.access.maxEffect}
              </span>
            )}
          </div>
        )}
        {grant && !connected && (
          <Alert>
            <AlertDescription>
              Scrape Weaver turned this workspace's access away (it was revoked there). Connect
              again to use its websites and accounts.
            </AlertDescription>
          </Alert>
        )}
      </CardContent>
      {session.dialog}
    </Card>
  );
}
