import type { Workspace } from "@scrapbook/contract";
import { Button } from "@scrapbook/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@scrapbook/ui/components/card";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { Switch } from "@scrapbook/ui/components/switch";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { client } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/settings/workspace")({
  component: WorkspaceSettingsPage,
});

function WorkspaceSettingsPage() {
  const { me } = Route.useRouteContext();
  const workspace = me.workspaces.find((w) => w.id === me.currentWorkspaceId);
  if (!workspace) return null;
  return <WorkspaceSettings key={workspace.id} workspace={workspace} />;
}

function WorkspaceSettings({ workspace }: { workspace: Workspace }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [name, setName] = useState(workspace.name);
  const [icon, setIcon] = useState(workspace.icon ?? "");
  const [aiEnabled, setAiEnabled] = useState(workspace.settings.aiEnabled ?? true);
  const [hidden, setHidden] = useState(!!workspace.settings.hiddenFromSearch);

  const save = useMutation({
    mutationFn: () =>
      client.workspaces.update({
        id: workspace.id,
        name: name.trim(),
        icon: icon.trim() || null,
        settings: { aiEnabled, hiddenFromSearch: hidden },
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
            <Label className="flex items-center gap-2">
              <Switch checked={aiEnabled} onCheckedChange={setAiEnabled} />
              AI enabled
            </Label>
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
