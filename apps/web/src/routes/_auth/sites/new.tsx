import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { pollConnect, useWeaverSession } from "@/components/weaver-session";
import { errorMessage } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/sites/new")({
  component: AddSite,
});

/**
 * Adds a website (ADR 0039): it continues on Scrape Weaver's page, where the person picks or
 * adds the site and its logins (passwords are typed there) and can sign in. The site is linked
 * here once a login is shared with the workspace.
 */
function AddSite() {
  const { me } = Route.useRouteContext();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const weaver = useWeaverSession();
  const [name, setName] = useState("");
  const [startUrl, setStartUrl] = useState("");

  const add = useMutation({
    mutationFn: () =>
      weaver.start(
        () =>
          client.accounts.connect({
            kind: "newSite",
            name: name.trim() || undefined,
            startUrl: startUrl.trim() || undefined,
          }),
        pollConnect,
        async (session) => {
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: orpc.sites.key() }),
            queryClient.invalidateQueries({ queryKey: orpc.accounts.key() }),
          ]);
          if (session.siteId) {
            toast.success("Website added");
            await navigate({ to: "/sites/$siteId", params: { siteId: session.siteId } });
          }
        },
      ),
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!me.weaver.configured || !me.weaver.connected) {
    return (
      <div className="mx-auto grid w-full max-w-3xl content-start gap-4 p-4">
        <h1 className="text-2xl font-semibold">Add a website</h1>
        <Alert>
          <AlertTitle>
            {me.weaver.configured ? "Connect Scrape Weaver first" : "Scrape Weaver isn't set up"}
          </AlertTitle>
          <AlertDescription>
            {me.weaver.configured ? (
              <>
                Websites live in Scrape Weaver. Connect this workspace to it in{" "}
                <Link to="/settings/workspace" className="underline">
                  Workspace settings
                </Link>
                .
              </>
            ) : (
              <>
                Websites live in Scrape Weaver. Set <code>SCRAPE_WEAVER_URL</code> on the server.
              </>
            )}
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <div className="mx-auto grid w-full max-w-3xl content-start gap-4 p-4">
      <h1 className="text-2xl font-semibold">Add a website</h1>
      <Card>
        <CardHeader>
          <CardTitle>Continue in Scrape Weaver</CardTitle>
          <CardDescription>
            Pick a site you already have there, or add it, with its logins. Passwords are typed into
            Scrape Weaver only. The logins you share with this workspace become its accounts here.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              add.mutate();
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1">
                <Label htmlFor="site-name">Name (optional)</Label>
                <Input
                  id="site-name"
                  placeholder="e.g. Shelf"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="site-url">Sign-in page (optional)</Label>
                <Input
                  id="site-url"
                  type="url"
                  placeholder="https://example.com/login"
                  value={startUrl}
                  onChange={(e) => setStartUrl(e.target.value)}
                />
              </div>
            </div>
            <p className="text-muted-foreground text-xs">
              These only prefill a new site in Scrape Weaver.
            </p>
            <Button type="submit" className="w-fit" disabled={add.isPending}>
              Continue in Scrape Weaver
            </Button>
          </form>
        </CardContent>
      </Card>
      {weaver.dialog}
    </div>
  );
}
