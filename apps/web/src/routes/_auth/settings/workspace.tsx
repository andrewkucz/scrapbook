import type { Workspace } from "@scrapbook/contract";
import { Button } from "@scrapbook/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@scrapbook/ui/components/card";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { Switch } from "@scrapbook/ui/components/switch";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { client } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/settings/workspace")({
  component: WorkspaceSettingsPage,
});

const DEFAULT_THRESHOLD = 0.6;

function WorkspaceSettingsPage() {
  const { me } = Route.useRouteContext();
  const workspace = me.workspaces.find((w) => w.id === me.currentWorkspaceId);
  if (!workspace) return null;
  return <WorkspaceSettings key={workspace.id} workspace={workspace} ai={me.ai} />;
}

function WorkspaceSettings({
  workspace,
  ai,
}: {
  workspace: Workspace;
  ai: { configured: boolean; model: string };
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [name, setName] = useState(workspace.name);
  const [icon, setIcon] = useState(workspace.icon ?? "");
  const [aiEnabled, setAiEnabled] = useState(workspace.settings.aiEnabled ?? true);
  const [hidden, setHidden] = useState(!!workspace.settings.hiddenFromSearch);
  const [threshold, setThreshold] = useState(
    workspace.settings.autoApplyThreshold ?? DEFAULT_THRESHOLD,
  );

  const save = useMutation({
    mutationFn: () =>
      client.workspaces.update({
        id: workspace.id,
        name: name.trim(),
        icon: icon.trim() || null,
        settings: { aiEnabled, hiddenFromSearch: hidden, autoApplyThreshold: threshold },
      }),
    onSuccess: async () => {
      toast.success("Workspace saved");
      await queryClient.invalidateQueries();
      await router.invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <div className="mx-auto grid w-full max-w-3xl content-start gap-4 p-4">
      <h1 className="text-2xl font-semibold">Workspace settings</h1>
      <Card>
        <CardHeader>
          <CardTitle>{workspace.name}</CardTitle>
        </CardHeader>
        <CardContent>
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate();
            }}
          >
            <div className="grid gap-3 sm:grid-cols-[5rem_1fr]">
              <div className="grid gap-1">
                <Label htmlFor="ws-icon">Icon</Label>
                <Input
                  id="ws-icon"
                  value={icon}
                  maxLength={32}
                  onChange={(e) => setIcon(e.target.value)}
                />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="ws-name">Name</Label>
                <Input id="ws-name" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
            </div>
            <p className="text-muted-foreground text-xs">
              Key <code className="text-foreground">{workspace.key}</code> (fixed). SQL views live
              in schema <code className="text-foreground">ws_{workspace.key}</code>.
            </p>
            <fieldset className="grid gap-3 border p-3">
              <legend className="px-1 text-sm font-medium">AI classification</legend>
              {ai.configured ? (
                <p className="text-muted-foreground text-xs">
                  The classifier's LLM step is available on this server (model{" "}
                  <code className="text-foreground">{ai.model}</code>). It only sees the candidate
                  routes left after rules, and only outputs a route.
                </p>
              ) : (
                <p className="text-xs text-amber-600 dark:text-amber-500">
                  The LLM step isn't available on this server: <code>OPENROUTER_API_KEY</code> isn't
                  set. Items no rule decides always go to triage, whatever these settings say.
                </p>
              )}
              <Label className="flex items-start gap-2 font-normal">
                <Switch checked={aiEnabled} onCheckedChange={setAiEnabled} />
                <span className="grid gap-0.5">
                  <span className="font-medium">Use the LLM for ambiguous items</span>
                  <span className="text-muted-foreground text-xs">
                    With AI off, items that rules don't decide go straight to triage. Rules always
                    apply either way.
                  </span>
                </span>
              </Label>
              <div className="grid gap-1">
                <Label htmlFor="ws-threshold">Auto-apply threshold</Label>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    aria-label="Auto-apply threshold slider"
                    min={0}
                    max={1}
                    step={0.05}
                    value={threshold}
                    disabled={!aiEnabled}
                    onChange={(e) => setThreshold(Number(e.target.value))}
                    className="accent-primary w-48"
                  />
                  <Input
                    id="ws-threshold"
                    type="number"
                    min={0}
                    max={1}
                    step={0.05}
                    className="w-20"
                    value={threshold}
                    disabled={!aiEnabled}
                    onChange={(e) => {
                      const n = Number(e.target.value);
                      if (e.target.value !== "" && n >= 0 && n <= 1) setThreshold(n);
                    }}
                  />
                </div>
                <p className="text-muted-foreground text-xs">
                  LLM picks with at least this confidence apply without triage; below it, the item
                  waits in triage with the pick pre-selected. Default {DEFAULT_THRESHOLD}. Routes
                  can override it. Tune it against the{" "}
                  <Link to="/decisions" className="underline">
                    decision log
                  </Link>
                  .
                </p>
              </div>
            </fieldset>
            <Label className="flex items-center gap-2">
              <Switch checked={hidden} onCheckedChange={setHidden} />
              Hidden from global search
            </Label>
            <Button type="submit" className="w-fit" disabled={!name.trim() || save.isPending}>
              Save
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
