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
import { parseList } from "@/lib/workspace-settings";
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
  ai: { configured: boolean; model: string; sitesModel: string };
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
  const [splitPurposes, setSplitPurposes] = useState(
    (workspace.settings.emailSplitPurposes ?? ["save"]).join(", "),
  );
  const [allowedSenders, setAllowedSenders] = useState(
    (workspace.settings.emailAllowedSenders ?? []).join("\n"),
  );

  const save = useMutation({
    mutationFn: () =>
      client.workspaces.update({
        id: workspace.id,
        name: name.trim(),
        icon: icon.trim() || null,
        settings: {
          aiEnabled,
          hiddenFromSearch: hidden,
          autoApplyThreshold: threshold,
          emailSplitPurposes: parseList(splitPurposes).map((p) => p.toLowerCase()),
          emailAllowedSenders: parseList(allowedSenders),
        },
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Workspace settings</h1>
        <Link to="/settings/export" className="text-muted-foreground text-sm underline">
          Export and backup schedule
        </Link>
      </div>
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
              <legend className="px-1 text-sm font-medium">AI</legend>
              {ai.configured ? (
                <p className="text-muted-foreground text-xs">
                  The LLM is available on this server. The classifier uses{" "}
                  <code className="text-foreground">{ai.model}</code>: it only sees the candidate
                  routes left after rules, and only outputs a route. Site sign-in drafts use{" "}
                  <code className="text-foreground">{ai.sitesModel}</code>.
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
                    With AI off, items that rules don't decide go straight to triage, and sites only
                    get detection's drafts. Rules always apply either way.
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
            <fieldset className="grid gap-3 border p-3">
              <legend className="px-1 text-sm font-medium">Email</legend>
              <p className="text-muted-foreground text-xs">
                Mail relayed to <code className="text-foreground">POST /api/v1/inbox/email</code>{" "}
                lands here when it's sent to{" "}
                <code className="text-foreground">purpose+{workspace.key}@your-domain</code>. The
                purpose (the part before <code>+</code>) is <code>source.purpose</code> in rules.
              </p>
              <div className="grid gap-1">
                <Label htmlFor="ws-split">Purposes that split links</Label>
                <Input
                  id="ws-split"
                  value={splitPurposes}
                  placeholder="save"
                  onChange={(e) => setSplitPurposes(e.target.value)}
                />
                <p className="text-muted-foreground text-xs">
                  Mail to these purposes becomes one inbox item per link. Others stay one item with
                  the mail's text. Comma-separated.
                </p>
              </div>
              <div className="grid gap-1">
                <Label htmlFor="ws-senders">Allowed senders</Label>
                <textarea
                  id="ws-senders"
                  rows={3}
                  value={allowedSenders}
                  placeholder={"me@example.com\n*@example.org"}
                  onChange={(e) => setAllowedSenders(e.target.value)}
                  className="border-input bg-background rounded-md border px-3 py-2 font-mono text-sm"
                />
                <p className="text-muted-foreground text-xs">
                  One per line: an address or <code>*@domain</code>. Empty accepts anyone; mail from
                  others is dropped.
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
