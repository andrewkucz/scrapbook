import { Alert, AlertDescription } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@scrapbook/ui/components/card";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { Switch } from "@scrapbook/ui/components/switch";
import { Textarea } from "@scrapbook/ui/components/textarea";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { useBridgeStatus } from "@/components/bridge";
import { errorMessage } from "@/lib/errors";
import { parseDomains } from "@/lib/sites";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/sites/new")({
  component: NewSite,
});

function NewSite() {
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const bridge = useBridgeStatus();
  const [name, setName] = useState("");
  const [startUrl, setStartUrl] = useState("");
  const [domains, setDomains] = useState("");
  const [definition, setDefinition] = useState("");
  const [inspect, setInspect] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const connected = !!bridge.data?.connected;

  const create = useMutation({
    mutationFn: async () => {
      let imported: Record<string, unknown> | undefined;
      if (definition.trim()) {
        try {
          imported = JSON.parse(definition) as Record<string, unknown>;
        } catch {
          throw new Error("The definition isn't valid JSON");
        }
      }
      const list = parseDomains(domains);
      const site = await client.sites.create({
        name: name.trim(),
        startUrl: startUrl.trim(),
        domains: list.length ? list : undefined,
        definition: imported,
      });
      const run =
        inspect && connected && !imported
          ? await client.sites.inspect({ id: site.id, useAi: true })
          : null;
      return { site, run };
    },
    onMutate: () => setError(null),
    onSuccess: async ({ site, run }) => {
      toast.success(`Added ${site.name}`);
      await queryClient.invalidateQueries({ queryKey: orpc.sites.key() });
      await navigate({
        to: "/sites/$siteId",
        params: { siteId: site.id },
        search: run ? { run: run.id } : {},
      });
    },
    onError: (e) => setError(errorMessage(e)),
  });

  return (
    <div className="mx-auto grid w-full max-w-3xl content-start gap-4 p-4">
      <h1 className="text-2xl font-semibold">Add website</h1>
      <Card>
        <CardHeader>
          <CardTitle>New website</CardTitle>
        </CardHeader>
        <CardContent>
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate();
            }}
          >
            {error && (
              <Alert variant="destructive">
                <AlertDescription className="break-words">{error}</AlertDescription>
              </Alert>
            )}
            <div className="grid gap-1">
              <Label htmlFor="site-name">Name</Label>
              <Input
                id="site-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="site-start">Start page</Label>
              <Input
                id="site-start"
                type="url"
                placeholder="https://www.example.com/"
                value={startUrl}
                onChange={(e) => setStartUrl(e.target.value)}
              />
              <span className="text-muted-foreground text-xs">
                Where you'd start: the home page is fine. Sessions are checked against it.
              </span>
            </div>
            <div className="grid gap-1">
              <Label htmlFor="site-domains">Domains</Label>
              <Input
                id="site-domains"
                placeholder="Default: the start page's domain"
                value={domains}
                onChange={(e) => setDomains(e.target.value)}
              />
              <span className="text-muted-foreground text-xs">
                Each covers its subdomains. Pages outside them are never opened for you, and the
                session is never sent outside them.
              </span>
            </div>
            <details>
              <summary className="cursor-pointer text-sm">
                Start from a definition (optional)
              </summary>
              <Textarea
                aria-label="Sign-in definition JSON"
                className="mt-2 h-48 font-mono text-xs"
                spellCheck={false}
                placeholder="Paste a sign-in definition exported from another workspace"
                value={definition}
                onChange={(e) => setDefinition(e.target.value)}
              />
            </details>
            <Label className="flex items-start gap-2 font-normal">
              <Switch
                checked={inspect && connected}
                disabled={!connected}
                onCheckedChange={setInspect}
              />
              <span className="grid gap-0.5">
                <span className="font-medium">Inspect it now</span>
                <span className="text-muted-foreground text-xs">
                  {connected
                    ? "Opens the website in the bridge's browser, finds the sign-in and drafts definitions."
                    : "Needs the bridge running on your computer (Connections › Bridge)."}
                </span>
              </span>
            </Label>
            <div>
              <Button type="submit" disabled={!name.trim() || !startUrl.trim() || create.isPending}>
                Add website
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
