/** Agent tokens for the MCP server (ADR 0022): create, show once, list, revoke, connect. */
import type { AgentToken, Workspace } from "@scrapbook/contract";
import { Badge } from "@scrapbook/ui/components/badge";
import { Button } from "@scrapbook/ui/components/button";
import { Checkbox } from "@scrapbook/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@scrapbook/ui/components/dialog";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { Switch } from "@scrapbook/ui/components/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Copy, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { TOKEN_PLACEHOLDER, lastUsedLabel, mcpClientConfig, mcpUrl } from "@/lib/agents";
import { errorMessage } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

import { ConfirmDialog } from "./confirm-dialog";

async function copyText(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`Copied ${what}`);
  } catch {
    toast.error("Couldn't copy; select it and copy it yourself");
  }
}

export function CopyButton({ text, what }: { text: string; what: string }) {
  return (
    <Button
      type="button"
      size="icon-sm"
      variant="outline"
      aria-label={`Copy ${what}`}
      title={`Copy ${what}`}
      onClick={() => void copyText(text, what)}
    >
      <Copy />
    </Button>
  );
}

/** A value on one line with a copy button. */
function CopyLine({ text, what }: { text: string; what: string }) {
  return (
    <div className="flex items-start gap-2">
      <code className="bg-muted min-w-0 flex-1 p-2 text-xs break-all">{text}</code>
      <CopyButton text={text} what={what} />
    </div>
  );
}

/** The MCP URL, the auth header and a client config, with the real token when there is one. */
export function ConnectionInstructions({
  workspace,
  token,
}: {
  workspace: Workspace;
  token: string | null;
}) {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const shown = token ?? TOKEN_PLACEHOLDER;
  const config = mcpClientConfig({ origin, workspaceKey: workspace.key, token: shown });
  return (
    <div className="grid gap-3 text-sm">
      <div className="grid gap-1">
        <span className="text-muted-foreground text-xs">MCP server (streamable HTTP)</span>
        <CopyLine text={mcpUrl(origin)} what="the MCP URL" />
      </div>
      <div className="grid gap-1">
        <span className="text-muted-foreground text-xs">Header</span>
        <CopyLine text={`Authorization: Bearer ${shown}`} what="the header" />
      </div>
      <div className="grid gap-1">
        <span className="text-muted-foreground text-xs">
          Client config (most MCP clients accept this <code>mcpServers</code> shape)
        </span>
        <div className="flex items-start gap-2">
          <pre className="bg-muted min-w-0 flex-1 overflow-auto p-2 text-xs">{config}</pre>
          <CopyButton text={config} what="the config" />
        </div>
      </div>
      <p className="text-muted-foreground text-xs">
        One token reaches one workspace. For an agent that should see two workspaces, create a token
        in each and add two server entries.
      </p>
    </div>
  );
}

const tokensKey = () => orpc.agents.tokens.queryKey({ input: {} });

export function CreateTokenDialog({
  open,
  onOpenChange,
  workspace,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspace: Workspace;
  onCreated: (token: string, item: AgentToken) => void;
}) {
  const queryClient = useQueryClient();
  const hidden = !!workspace.settings.hiddenFromSearch;
  const [name, setName] = useState("");
  const [canPropose, setCanPropose] = useState(false);
  const [allowHidden, setAllowHidden] = useState(false);

  const create = useMutation({
    mutationFn: () =>
      client.agents.createToken({
        name: name.trim(),
        canPropose,
        allowHidden: hidden ? allowHidden : undefined,
      }),
    onSuccess: async ({ token, item }) => {
      onCreated(token, item);
      onOpenChange(false);
      setName("");
      setCanPropose(false);
      setAllowHidden(false);
      await queryClient.invalidateQueries({ queryKey: tokensKey() });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New agent token</DialogTitle>
          <DialogDescription>
            For the <strong>{workspace.name}</strong> workspace only.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <div className="grid gap-1">
            <Label htmlFor="agent-token-name">Name</Label>
            <Input
              id="agent-token-name"
              value={name}
              maxLength={100}
              placeholder="e.g. Desktop assistant"
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
            <span className="text-muted-foreground text-xs">
              Shown on its proposals as "Agent: name".
            </span>
          </div>
          <Label className="flex items-start gap-2 font-normal">
            <Switch checked={canPropose} onCheckedChange={setCanPropose} />
            <span className="grid gap-0.5">
              <span className="font-medium">Can propose</span>
              <span className="text-muted-foreground text-xs">
                Adds tools to propose new records and sends. They land in triage and happen only if
                you accept them. Off: read-only.
              </span>
            </span>
          </Label>
          {hidden && (
            <Label className="flex items-start gap-2 border border-amber-500/50 p-2 font-normal">
              <Checkbox
                checked={allowHidden}
                onCheckedChange={(v) => setAllowHidden(v === true)}
                className="mt-0.5"
              />
              <span className="text-xs">
                This workspace is hidden from search. I want an agent to read everything in it
                anyway.
              </span>
            </Label>
          )}
          <DialogFooter>
            <Button
              type="submit"
              disabled={!name.trim() || (hidden && !allowHidden) || create.isPending}
            >
              Create token
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function TokensTable({ tokens }: { tokens: AgentToken[] }) {
  const queryClient = useQueryClient();
  const [deleting, setDeleting] = useState<AgentToken | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => client.agents.deleteToken({ id }),
    onSuccess: async () => {
      toast.success("Token revoked");
      setDeleting(null);
      await queryClient.invalidateQueries({ queryKey: tokensKey() });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (tokens.length === 0) {
    return <p className="text-muted-foreground px-4 text-sm">No tokens yet.</p>;
  }
  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">Name</TableHead>
            <TableHead>Token</TableHead>
            <TableHead>Access</TableHead>
            <TableHead>Last used</TableHead>
            <TableHead>Created</TableHead>
            <TableHead className="pr-4" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {tokens.map((t) => (
            <TableRow key={t.id}>
              <TableCell className="pl-4 font-medium">{t.name}</TableCell>
              <TableCell>
                <code className="text-xs">{t.prefix}…</code>
              </TableCell>
              <TableCell>
                {t.canPropose ? (
                  <Badge variant="outline">read + propose</Badge>
                ) : (
                  <Badge variant="secondary">read</Badge>
                )}
              </TableCell>
              <TableCell
                className="text-muted-foreground"
                title={t.lastUsedAt ? new Date(t.lastUsedAt).toLocaleString() : undefined}
              >
                {lastUsedLabel(t.lastUsedAt)}
              </TableCell>
              <TableCell className="text-muted-foreground">
                {new Date(t.createdAt).toLocaleDateString()}
              </TableCell>
              <TableCell className="pr-4 text-right">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Revoke ${t.name}`}
                  onClick={() => setDeleting(t)}
                >
                  <Trash2 />
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Revoke "${deleting?.name}"?`}
        confirmLabel="Revoke"
        destructive
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
      >
        Agents using it lose access at once. Proposals it already made stay in the inbox.
      </ConfirmDialog>
    </>
  );
}
