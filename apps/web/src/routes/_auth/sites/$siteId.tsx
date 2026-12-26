import type { Account, SiteAuthVersion } from "@scrapbook/contract";
import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@scrapbook/ui/components/dialog";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { FileCode, Pencil, Plus, ScanSearch, Sparkles } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { BridgeMissing, useBridgeStatus } from "@/components/bridge";
import { DeleteButton } from "@/components/confirm-dialog";
import { CapabilitiesCard } from "@/components/site-capabilities";
import {
  AccountsTable,
  DefinitionDialog,
  DefinitionSummary,
  LoginAccountDialog,
  RunView,
  RunsList,
  VersionsTable,
  useSiteInvalidate,
} from "@/components/sites";
import { errorMessage } from "@/lib/errors";
import { exampleDefinition, isActiveRun, parseDomains } from "@/lib/sites";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/sites/$siteId")({
  // `?run=<id>` shows that run live.
  validateSearch: (s: Record<string, unknown>): { run?: string } => ({
    run: typeof s.run === "string" && s.run ? s.run : undefined,
  }),
  loader: async ({ context, params }) => {
    const input = { id: params.siteId };
    await Promise.all([
      context.queryClient.ensureQueryData(orpc.sites.get.queryOptions({ input })),
      context.queryClient.ensureQueryData(orpc.sites.versions.queryOptions({ input })),
      context.queryClient.ensureQueryData(orpc.sites.accounts.queryOptions({ input })),
      context.queryClient.ensureQueryData(orpc.sites.runs.queryOptions({ input })),
      context.queryClient.ensureQueryData(orpc.sites.capabilities.queryOptions({ input })),
    ]);
  },
  component: SitePage,
});

function SitePage() {
  const { siteId } = Route.useParams();
  const { run: openRun } = Route.useSearch();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const { me } = Route.useRouteContext();
  const workspace = me.workspaces.find((w) => w.id === me.currentWorkspaceId);
  const aiAvailable = me.ai.configured && workspace?.settings.aiEnabled !== false;
  const input = { id: siteId };
  const { data: site } = useSuspenseQuery(orpc.sites.get.queryOptions({ input }));
  const { data: versions } = useSuspenseQuery(orpc.sites.versions.queryOptions({ input }));
  const { data: accounts } = useSuspenseQuery({
    ...orpc.sites.accounts.queryOptions({ input }),
    refetchInterval: (q) => (q.state.data?.some((a) => a.activeRunId) ? 3_000 : false),
  });
  const { data: runs } = useSuspenseQuery({
    ...orpc.sites.runs.queryOptions({ input }),
    refetchInterval: (q) => (q.state.data?.some((r) => isActiveRun(r.status)) ? 3_000 : false),
  });
  const bridge = useBridgeStatus();
  const connected = !!bridge.data?.connected;
  const invalidate = useSiteInvalidate(siteId);

  const [editingSite, setEditingSite] = useState(false);
  const [addingAccount, setAddingAccount] = useState(false);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [definitionText, setDefinitionText] = useState<string | null>(null);

  const showRun = (id: string | undefined) =>
    void navigate({ search: id ? { run: id } : {}, replace: true });

  const inspect = useMutation({
    mutationFn: () => client.sites.inspect({ id: siteId, useAi: aiAvailable }),
    onSuccess: async (r) => {
      showRun(r.id);
      await invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const propose = useMutation({
    mutationFn: () => client.sites.propose({ id: siteId }),
    onSuccess: async (v) => {
      toast.success(`AI drafted v${v.version}: ${v.note ?? ""}`);
      await invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const signIn = useMutation({
    mutationFn: (args: { accountId: string; versionId?: string; mode?: "auto" | "manual" }) =>
      client.sites.signIn({ id: siteId, ...args }),
    onSuccess: async (r) => {
      showRun(r.id);
      await invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => client.sites.delete({ id: siteId }),
    onSuccess: async () => {
      toast.success(`Deleted ${site.name}`);
      await navigate({ to: "/sites" });
      queryClient.removeQueries({ queryKey: orpc.sites.get.queryKey({ input }) });
      await queryClient.invalidateQueries({ queryKey: orpc.sites.key() });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const active = versions.find((v) => v.status === "active") ?? null;
  const latest = versions[0] ?? null;
  const editFrom = (v: SiteAuthVersion | null) =>
    setDefinitionText(v ? JSON.stringify(v.definition, null, 2) : exampleDefinition(site.startUrl));

  return (
    <div className="mx-auto grid w-full max-w-5xl content-start gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{site.name}</h1>
        <code className="text-muted-foreground text-sm">{site.provider}</code>
        <span className="ml-auto flex gap-2">
          <Button variant="outline" onClick={() => setEditingSite(true)}>
            <Pencil /> Edit
          </Button>
          <DeleteButton
            title={`Delete ${site.name}?`}
            pending={remove.isPending}
            onConfirm={() => remove.mutate()}
          >
            Its definitions, sessions and runs are deleted. Its accounts stay.
          </DeleteButton>
        </span>
      </div>
      <p className="text-muted-foreground -mt-2 text-sm break-all">
        {site.startUrl} · {site.domains.join(", ")}
      </p>

      {!connected && bridge.data && <BridgeMissing />}

      {openRun && (
        <Card>
          <CardContent>
            <RunView
              site={site}
              runId={openRun}
              aiAvailable={aiAvailable}
              onClose={() => showRun(undefined)}
            />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Sign-in</CardTitle>
          <CardDescription>
            {active
              ? `v${active.version} signs accounts in.`
              : versions.length
                ? "No definition has worked yet: sign an account in with a draft (from its menu below) to test it."
                : "Inspect the website: the bridge opens it, finds the sign-in, and drafts definitions."}
          </CardDescription>
          <CardAction className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={!connected || inspect.isPending}
              onClick={() => inspect.mutate()}
            >
              <ScanSearch /> Inspect
            </Button>
            {aiAvailable && (
              <Button
                size="sm"
                variant="outline"
                disabled={propose.isPending}
                title={`Drafts a definition from the latest inspection (${me.ai.sitesModel})`}
                onClick={() => propose.mutate()}
              >
                <Sparkles /> {propose.isPending ? "Asking…" : "Ask AI"}
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => editFrom(active ?? latest)}>
              <FileCode /> Write one
            </Button>
          </CardAction>
        </CardHeader>
        {active && (
          <CardContent>
            <DefinitionSummary site={site} definition={active.definition} />
          </CardContent>
        )}
        {!aiAvailable && (
          <CardContent>
            <p className="text-muted-foreground text-xs">
              AI is {me.ai.configured ? "off for this workspace" : "not configured on the server"}:
              drafts come from detection only.
            </p>
          </CardContent>
        )}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Accounts</CardTitle>
          <CardDescription>
            Each account signs in once and keeps its session; it's checked every few hours. Use it
            in imports and lookups like any account.
          </CardDescription>
          <CardAction>
            <Button size="sm" onClick={() => setAddingAccount(true)}>
              <Plus /> Add account
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="px-0">
          <AccountsTable
            site={site}
            accounts={accounts}
            canRun={connected}
            onSignIn={(accountId, mode) => signIn.mutate({ accountId, mode })}
            onEdit={setEditingAccount}
            onOpenRun={(id) => showRun(id)}
          />
        </CardContent>
      </Card>

      <CapabilitiesCard
        site={site}
        accounts={accounts}
        connected={connected}
        aiAvailable={aiAvailable}
        onOpenRun={(id) => showRun(id)}
      />

      <Card>
        <CardHeader>
          <CardTitle>Sign-in definitions</CardTitle>
          <CardDescription>
            Versions of how to sign in. Drafts come from detection, AI or you; one becomes the one
            in use after a sign-in works with it.
          </CardDescription>
        </CardHeader>
        <CardContent className="px-0">
          <VersionsTable
            site={site}
            versions={versions}
            accounts={connected ? accounts : []}
            onEdit={editFrom}
            onSignIn={(accountId, versionId) => signIn.mutate({ accountId, versionId })}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Runs</CardTitle>
        </CardHeader>
        <CardContent className="px-0">
          <RunsList runs={runs} onOpen={(id) => showRun(id)} />
        </CardContent>
      </Card>

      {versions.some((v) => v.status === "active") &&
        site.sessions.expired + site.sessions.error > 0 && (
          <Alert>
            <AlertTitle>Some sessions need a sign-in</AlertTitle>
            <AlertDescription>
              Imports and lookups using those accounts fail until they're signed in again.
            </AlertDescription>
          </Alert>
        )}

      <LoginAccountDialog site={site} open={addingAccount} onOpenChange={setAddingAccount} />
      {editingAccount && (
        <LoginAccountDialog
          key={editingAccount.id}
          site={site}
          account={editingAccount}
          open
          onOpenChange={(o) => !o && setEditingAccount(null)}
        />
      )}
      <DefinitionDialog
        site={site}
        initial={definitionText ?? ""}
        open={definitionText !== null}
        onOpenChange={(o) => !o && setDefinitionText(null)}
      />
      <EditSiteDialog open={editingSite} onOpenChange={setEditingSite} siteId={siteId} />
    </div>
  );
}

function EditSiteDialog({
  siteId,
  open,
  onOpenChange,
}: {
  siteId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data: site } = useSuspenseQuery(orpc.sites.get.queryOptions({ input: { id: siteId } }));
  const invalidate = useSiteInvalidate(siteId);
  const [name, setName] = useState(site.name);
  const [startUrl, setStartUrl] = useState(site.startUrl);
  const [domains, setDomains] = useState(site.domains.join(", "));
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      client.sites.update({
        id: siteId,
        name: name.trim(),
        startUrl: startUrl.trim(),
        domains: parseDomains(domains),
      }),
    onMutate: () => setError(null),
    onSuccess: async () => {
      toast.success("Website saved");
      await invalidate();
      onOpenChange(false);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) {
          setName(site.name);
          setStartUrl(site.startUrl);
          setDomains(site.domains.join(", "));
        }
        onOpenChange(o);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit {site.name}</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="grid gap-1">
            <Label htmlFor="edit-site-name">Name</Label>
            <Input id="edit-site-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="edit-site-start">Start page</Label>
            <Input
              id="edit-site-start"
              value={startUrl}
              onChange={(e) => setStartUrl(e.target.value)}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="edit-site-domains">Domains</Label>
            <Input
              id="edit-site-domains"
              value={domains}
              onChange={(e) => setDomains(e.target.value)}
            />
            <span className="text-muted-foreground text-xs">
              Changing them doesn't change saved definitions; ones that leave the domains stop
              working.
            </span>
          </div>
          <DialogFooter>
            <Button type="submit" disabled={!name.trim() || save.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
