/** The local bridge (ADR 0032): its status, tokens, how to start it, and a page to try it on. */
import type { BridgeStatus, BridgeToken, BridgeTry } from "@scrapbook/contract";
import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Badge } from "@scrapbook/ui/components/badge";
import { Button } from "@scrapbook/ui/components/button";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { MonitorX, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { lastUsedLabel } from "@/lib/agents";
import { errorMessage } from "@/lib/errors";
import { BRIDGE_RUN, bridgeCommands } from "@/lib/sites";
import { client, orpc } from "@/utils/orpc";

import { CopyButton } from "./agent-tokens";
import { ConfirmDialog } from "./confirm-dialog";

/** Polls the bridge's status; cheap (it's in memory on the server). */
export function useBridgeStatus() {
  return useQuery({ ...orpc.bridge.status.queryOptions({ input: {} }), refetchInterval: 5_000 });
}

export function BridgeStatusLine({ status }: { status: BridgeStatus | undefined }) {
  if (!status) return <span className="text-muted-foreground text-sm">Checking…</span>;
  if (!status.connected) {
    return (
      <span className="flex items-center gap-2 text-sm">
        <Badge variant="secondary">Not connected</Badge>
        <span className="text-muted-foreground">Start the bridge on your computer.</span>
      </span>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2 text-sm">
      <Badge>Connected</Badge>
      <span>
        <strong>{status.tokenName}</strong>
        {status.hello && (
          <span className="text-muted-foreground">
            {" "}
            · {status.hello.browser}
            {status.hello.headless ? " (no windows)" : ""} · {status.hello.platform} · bridge{" "}
            {status.hello.version}
          </span>
        )}
      </span>
      {status.hello && (status.hello.protocol ?? 1) < 2 && (
        <span className="text-amber-600">
          · too old for website capabilities: restart it with {BRIDGE_RUN}
        </span>
      )}
      {status.sessions.length > 0 && (
        <span className="text-muted-foreground">
          · {status.sessions.length} window{status.sessions.length === 1 ? "" : "s"} open
        </span>
      )}
    </span>
  );
}

/** Shown on site pages while no bridge is connected. */
export function BridgeMissing() {
  return (
    <Alert>
      <MonitorX />
      <AlertTitle>No bridge connected</AlertTitle>
      <AlertDescription>
        Inspecting and signing in need the bridge running on your computer.{" "}
        <Link to="/settings/bridge" className="underline underline-offset-2">
          Set it up
        </Link>
        .
      </AlertDescription>
    </Alert>
  );
}

function CopyLine({ text, what }: { text: string; what: string }) {
  return (
    <div className="flex items-start gap-2">
      <code className="bg-muted min-w-0 flex-1 p-2 text-xs break-all">{text}</code>
      <CopyButton text={text} what={what} />
    </div>
  );
}

export function BridgeInstructions() {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const commands = bridgeCommands(origin);
  return (
    <div className="grid gap-3 text-sm">
      <p className="text-muted-foreground">
        In a terminal on the computer whose browser should sign in. It needs Node.js 22 or later.
      </p>
      <ol className="grid list-decimal gap-3 pl-5">
        <li className="grid gap-1">
          <span>
            The first time, run this. It asks for a token from above, keeps it in
            ~/.scrapbook-bridge, and downloads Chromium.
          </span>
          <CopyLine text={commands.first} what="the command" />
        </li>
        <li className="grid gap-1">
          <span>After that, start it whenever you sign in or inspect a site.</span>
          <CopyLine text={commands.start} what="the command" />
        </li>
      </ol>
      <p className="text-muted-foreground text-xs">
        <code>pnpm dlx</code> or <code>vpx</code> work in place of <code>npx</code>. Add{" "}
        <code>--channel chrome</code> to use your installed Chrome instead of downloading Chromium.
      </p>
      <p className="text-muted-foreground text-xs">
        The bridge dials out to this server; nothing listens on your computer. It only runs the
        sign-in steps it's sent, opens pages only on your sites' domains (never local addresses),
        and types a password only into a field on the site's own sign-in domains. Sessions it
        captures are stored encrypted here.
      </p>
    </div>
  );
}

const tokensKey = () => orpc.bridge.tokens.queryKey({ input: {} });

export function CreateBridgeTokenDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (token: string, item: BridgeToken) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: () => client.bridge.createToken({ name: name.trim() }),
    onSuccess: async ({ token, item }) => {
      onCreated(token, item);
      onOpenChange(false);
      setName("");
      await queryClient.invalidateQueries({ queryKey: tokensKey() });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New bridge token</DialogTitle>
          <DialogDescription>
            One token per computer. It reaches this workspace only.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <div className="grid gap-1">
            <Label htmlFor="bridge-token-name">Name</Label>
            <Input
              id="bridge-token-name"
              value={name}
              maxLength={100}
              placeholder="e.g. MacBook"
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button type="submit" disabled={!name.trim() || create.isPending}>
              Create token
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function BridgeTokensTable({ tokens }: { tokens: BridgeToken[] }) {
  const queryClient = useQueryClient();
  const [deleting, setDeleting] = useState<BridgeToken | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => client.bridge.deleteToken({ id }),
    onSuccess: async () => {
      toast.success("Token revoked; its bridge was disconnected");
      setDeleting(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: tokensKey() }),
        queryClient.invalidateQueries({ queryKey: orpc.bridge.status.key() }),
      ]);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (tokens.length === 0)
    return <p className="text-muted-foreground px-4 text-sm">No tokens yet.</p>;
  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">Name</TableHead>
            <TableHead>Token</TableHead>
            <TableHead>Browser</TableHead>
            <TableHead>Last connected</TableHead>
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
              <TableCell className="text-muted-foreground">
                {t.lastHello ? `${t.lastHello.browser} · ${t.lastHello.platform}` : "—"}
              </TableCell>
              <TableCell
                className="text-muted-foreground"
                title={t.lastConnectedAt ? new Date(t.lastConnectedAt).toLocaleString() : undefined}
              >
                {lastUsedLabel(t.lastConnectedAt)}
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
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Revoke "${deleting?.name}"?`}
        confirmLabel="Revoke"
        destructive
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
      >
        Its bridge is disconnected now and can't connect again.
      </ConfirmDialog>
    </>
  );
}

/** Opens a page in the bridge's browser and shows what the hub sees. */
export function TryBridge({ connected }: { connected: boolean }) {
  const [url, setUrl] = useState("https://example.com");
  const [result, setResult] = useState<BridgeTry | null>(null);
  const run = useMutation({
    mutationFn: () => client.bridge.try({ url: url.trim() }),
    onMutate: () => setResult(null),
    onSuccess: setResult,
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="grid gap-3">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run.mutate();
        }}
      >
        <Input
          aria-label="Page URL"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://…"
        />
        <Button type="submit" disabled={!connected || run.isPending || !url.trim()}>
          {run.isPending ? "Opening…" : "Open"}
        </Button>
      </form>
      {result && (
        <div className="grid gap-3 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <img
            src={result.screenshot}
            alt={`Screenshot of ${result.title}`}
            className="w-full border"
          />
          <dl className="grid content-start gap-1 text-sm">
            <dt className="text-muted-foreground text-xs">Page</dt>
            <dd className="break-all">
              {result.title || "Untitled"}{" "}
              <span className="text-muted-foreground">({result.status ?? "?"})</span>
            </dd>
            <dt className="text-muted-foreground text-xs">Way in</dt>
            <dd>{result.loginEntry ? `"${result.loginEntry}"` : "none found"}</dd>
            <dt className="text-muted-foreground text-xs">Sign-in form</dt>
            <dd>
              {result.loginForm === "password"
                ? "username and password"
                : result.loginForm === "identifier"
                  ? "username first"
                  : "none on this page"}
            </dd>
            <dt className="text-muted-foreground text-xs">Challenge</dt>
            <dd>{result.challenge ?? "none"}</dd>
            <dt className="text-muted-foreground text-xs">Requests seen</dt>
            <dd>{result.requests}</dd>
          </dl>
          <details className="md:col-span-2">
            <summary className="cursor-pointer text-sm">What the AI proposer would see</summary>
            <pre className="bg-muted mt-2 max-h-80 overflow-auto p-2 text-xs whitespace-pre-wrap">
              {result.outline}
            </pre>
          </details>
        </div>
      )}
    </div>
  );
}
