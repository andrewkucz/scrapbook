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
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@scrapbook/ui/components/sidebar";
import { Switch } from "@scrapbook/ui/components/switch";
import { KEY_PATTERN, toKey } from "@scrapbook/fields/defs";
import { useMutation } from "@tanstack/react-query";
import { ChevronsUpDown, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { useSwitchWorkspace } from "@/lib/workspace";
import { client } from "@/utils/orpc";

export type Me = Awaited<ReturnType<typeof client.me.get>>;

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

/** The sidebar's workspace (org) switcher: the current workspace, the others, and "New workspace". */
export default function WorkspaceSwitcher({ me }: { me: Me }) {
  const { isMobile } = useSidebar();
  const switchTo = useSwitchWorkspace();
  const [creating, setCreating] = useState(false);
  const current = me.workspaces.find((w) => w.id === me.currentWorkspaceId);

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <SidebarMenuButton
                size="lg"
                className="data-popup-open:bg-sidebar-accent data-popup-open:text-sidebar-accent-foreground"
              />
            }
          >
            <WorkspaceMark icon={current?.icon} name={current?.name} />
            <div className="grid flex-1 text-left text-sm leading-tight">
              <span className="truncate font-medium">{current?.name ?? "Workspace"}</span>
              <span className="text-muted-foreground truncate text-xs">
                {me.workspaces.length === 1 ? "1 workspace" : `${me.workspaces.length} workspaces`}
              </span>
            </div>
            <ChevronsUpDown className="ml-auto opacity-50" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="bg-card min-w-56"
            align="start"
            side={isMobile ? "bottom" : "right"}
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={me.currentWorkspaceId}
                onValueChange={(id: string) => {
                  if (id !== me.currentWorkspaceId) void switchTo(id);
                }}
              >
                {me.workspaces.map((w) => (
                  <DropdownMenuRadioItem key={w.id} value={w.id}>
                    <WorkspaceMark icon={w.icon} name={w.name} small />
                    {w.name}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => setCreating(true)}>
              <Plus /> New workspace…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <NewWorkspaceDialog open={creating} onOpenChange={setCreating} />
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

/** The workspace's emoji icon, or its initial, in a square. */
function WorkspaceMark({
  icon,
  name,
  small,
}: {
  icon?: string | null;
  name?: string;
  small?: boolean;
}) {
  return (
    <span
      className={`bg-sidebar-primary text-sidebar-primary-foreground flex shrink-0 items-center justify-center ${
        small ? "size-5 text-xs" : "size-8 text-base"
      }`}
    >
      {icon || (name?.[0]?.toUpperCase() ?? "W")}
    </span>
  );
}
