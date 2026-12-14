import { Button } from "@scrapbook/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@scrapbook/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@scrapbook/ui/components/dropdown-menu";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { Switch } from "@scrapbook/ui/components/switch";
import { KEY_PATTERN, toKey } from "@scrapbook/fields/defs";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronsUpDown } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";
import { errorMessage } from "@/lib/errors";
import { useSwitchWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

function NewWorkspaceDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const switchTo = useSwitchWorkspace();
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [aiEnabled, setAiEnabled] = useState(true);
  const keyInvalid = key !== "" && !KEY_PATTERN.test(key);

  const create = useMutation({
    mutationFn: () =>
      client.workspaces.create({
        name: name.trim(),
        key: key || undefined,
        settings: { aiEnabled },
      }),
    onSuccess: async (ws) => {
      onOpenChange(false);
      setName("");
      setKey("");
      toast.success(`Created ${ws.name}`);
      await switchTo(ws.id);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New workspace</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <div className="grid gap-1">
            <Label htmlFor="ws-name">Name</Label>
            <Input id="ws-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="ws-key">Key (optional)</Label>
            <Input
              id="ws-key"
              className="font-mono"
              value={key}
              placeholder={toKey(name || "workspace", "workspace")}
              aria-invalid={keyInvalid || undefined}
              onChange={(e) => setKey(e.target.value)}
            />
            <span className="text-muted-foreground text-xs">
              Fixed once created; names the SQL schema{" "}
              <code>ws_{key || toKey(name || "workspace", "workspace")}</code>.
            </span>
          </div>
          <Label className="flex items-center gap-2">
            <Switch checked={aiEnabled} onCheckedChange={setAiEnabled} />
            AI enabled
          </Label>
          <DialogFooter>
            <Button type="submit" disabled={!name.trim() || keyInvalid || create.isPending}>
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function WorkspaceSwitcher() {
  const navigate = useNavigate();
  const { data: session } = authClient.useSession();
  const me = useQuery({ ...orpc.me.get.queryOptions(), enabled: !!session });
  const switchTo = useSwitchWorkspace();
  const [creating, setCreating] = useState(false);

  if (!session || !me.data) return null;
  const current = me.data.workspaces.find((w) => w.id === me.data.currentWorkspaceId);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline" />}>
          {current?.icon} {current?.name ?? "Workspace"} <ChevronsUpDown className="opacity-50" />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="bg-card w-56" align="start">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={me.data.currentWorkspaceId}
              onValueChange={(id: string) => {
                if (id !== me.data.currentWorkspaceId) void switchTo(id);
              }}
            >
              {me.data.workspaces.map((w) => (
                <DropdownMenuRadioItem key={w.id} value={w.id}>
                  {w.icon} {w.name}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => setCreating(true)}>New workspace…</DropdownMenuItem>
          <DropdownMenuItem onClick={() => void navigate({ to: "/settings/workspace" })}>
            Workspace settings
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void navigate({ to: "/settings/agents" })}>
            Agents
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void navigate({ to: "/settings/export" })}>
            Export workspace
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <NewWorkspaceDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}
