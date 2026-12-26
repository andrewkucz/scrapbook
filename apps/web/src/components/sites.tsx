/**
 * Sites (ADR 0033): sign-in definitions and their versions, login accounts and their sessions,
 * and the live view of an inspection or a sign-in.
 */
import type {
  Account,
  Site,
  SiteAccount,
  SiteAuthVersion,
  SiteRunSummary,
} from "@scrapbook/contract";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@scrapbook/ui/components/dropdown-menu";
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
import { Textarea } from "@scrapbook/ui/components/textarea";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ellipsis, Hand, LogIn, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { lastUsedLabel } from "@/lib/agents";
import { errorMessage } from "@/lib/errors";
import {
  SESSION_LABEL,
  VERSION_SOURCE_LABEL,
  definitionSummary,
  foreignCredentialDomains,
  isActiveRun,
  runTone,
  sessionTone,
} from "@/lib/sites";
import { client, orpc } from "@/utils/orpc";

import { ConfirmDialog } from "./confirm-dialog";
import { JsonBlock } from "./json-block";

/** Refreshes everything a site page shows. */
export function useSiteInvalidate(siteId: string) {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.sites.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.accounts.key() }),
    ]).then(() => siteId);
}

// ---------- Login accounts ----------

/**
 * Adds or edits a login account. The password is optional: without one, sign-ins wait for you
 * to type it. Stored values are never shown; leaving a field empty keeps it.
 */
export function LoginAccountDialog({
  site,
  account,
  open,
  onOpenChange,
}: {
  site: Site;
  account?: Account;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const invalidate = useSiteInvalidate(site.id);
  const [label, setLabel] = useState(account?.label ?? "");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [totpSecret, setTotpSecret] = useState("");
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setUsername("");
    setPassword("");
    setTotpSecret("");
    setError(null);
    if (!account) setLabel("");
  };

  const save = useMutation({
    mutationFn: () => {
      const credential = {
        type: "login" as const,
        ...(username.trim() ? { username: username.trim() } : {}),
        ...(password ? { password } : {}),
        ...(totpSecret.trim() ? { totpSecret: totpSecret.trim() } : {}),
      };
      const changed = !!(username.trim() || password || totpSecret.trim());
      return account
        ? client.accounts.update({
            id: account.id,
            label: label.trim(),
            credential: changed ? credential : undefined,
          })
        : client.accounts.create({ provider: site.provider, label: label.trim(), credential });
    },
    onMutate: () => setError(null),
    onSuccess: async (saved) => {
      toast.success(account ? "Account saved" : `Added ${saved.label}`);
      await invalidate();
      reset();
      onOpenChange(false);
    },
    onError: (e) => setError(errorMessage(e)),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {account ? `Edit ${account.label}` : `Add a ${site.name} account`}
          </DialogTitle>
          <DialogDescription>
            Stored encrypted. The password is only ever typed by the bridge into the site's own
            sign-in form; nothing else, not even the AI, sees it.
            {account ? ` Now: ${account.hint}. Empty fields keep what's stored.` : ""}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (label.trim()) save.mutate();
          }}
        >
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="grid gap-1">
            <Label htmlFor="login-label">Label</Label>
            <Input
              id="login-label"
              placeholder="e.g. Personal"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              autoFocus
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="login-username">Username or email</Label>
            <Input
              id="login-username"
              autoComplete="off"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="login-password">Password</Label>
            <Input
              id="login-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <span className="text-muted-foreground text-xs">
              Optional: without one, each sign-in opens the page and waits for you.
            </span>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="login-totp">Authenticator secret</Label>
            <Input
              id="login-totp"
              type="password"
              autoComplete="off"
              placeholder="Base32 secret or otpauth:// link"
              value={totpSecret}
              onChange={(e) => setTotpSecret(e.target.value)}
            />
            <span className="text-muted-foreground text-xs">
              Optional. Only for sign-in steps that type a <code>totp</code> code.
            </span>
          </div>
          <DialogFooter>
            <Button type="submit" disabled={!label.trim() || save.isPending}>
              {account ? "Save" : "Add account"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------- Definitions ----------

/** Edits a definition as JSON and saves it as a new draft. */
export function DefinitionDialog({
  site,
  initial,
  open,
  onOpenChange,
}: {
  site: Site;
  initial: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const invalidate = useSiteInvalidate(site.id);
  const [text, setText] = useState(initial);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => {
      let definition: Record<string, unknown>;
      try {
        definition = JSON.parse(text) as Record<string, unknown>;
      } catch {
        throw new Error("That isn't valid JSON");
      }
      return client.sites.saveVersion({ id: site.id, definition, note: note.trim() || null });
    },
    onMutate: () => setError(null),
    onSuccess: async (v) => {
      toast.success(`Saved draft v${v.version}; test it with a sign-in`);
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
          setText(initial);
          setError(null);
        }
        onOpenChange(o);
      }}
    >
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Sign-in definition</DialogTitle>
          <DialogDescription>
            Steps are <code>goto</code>, <code>click</code>, <code>fill</code> (a{" "}
            <code>credential</code>: username, password or totp; or a <code>value</code>),{" "}
            <code>press</code>, <code>waitFor</code> and <code>handOver</code>. Targets are{" "}
            <code>{"{css}"}</code>, <code>{"{role, name}"}</code>, <code>{"{label}"}</code>,{" "}
            <code>{"{placeholder}"}</code> or <code>{"{text}"}</code>. Saving makes a new draft.
          </DialogDescription>
        </DialogHeader>
        {error && (
          <Alert variant="destructive">
            <AlertDescription className="break-words">{error}</AlertDescription>
          </Alert>
        )}
        <Textarea
          aria-label="Definition JSON"
          className="h-96 font-mono text-xs"
          spellCheck={false}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <Input
          aria-label="Note"
          placeholder="Note (optional)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <DialogFooter>
          <Button disabled={save.isPending} onClick={() => save.mutate()}>
            Save as draft
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What a definition does, in sentences. */
export function DefinitionSummary({ site, definition }: { site: Site; definition: unknown }) {
  const summary = definitionSummary(definition);
  if (!summary) return <p className="text-destructive text-sm">This definition isn't valid.</p>;
  const foreign = foreignCredentialDomains(summary.credentialDomains, site.domains);
  return (
    <div className="grid gap-2 text-sm">
      <p>
        {summary.strategy}, starting at <span className="break-all">{summary.loginUrl}</span>.
      </p>
      {summary.steps.length > 0 && (
        <ol className="text-muted-foreground grid list-decimal gap-0.5 pl-5">
          {summary.steps.map((s, i) => (
            <li key={i} className="break-words">
              {s}
            </li>
          ))}
        </ol>
      )}
      <p className="text-muted-foreground">Session check: {summary.check}</p>
      {foreign.length > 0 && (
        <Alert>
          <TriangleAlert />
          <AlertTitle>Credentials go to {foreign.join(", ")}</AlertTitle>
          <AlertDescription>
            That's outside the site's domains. Fine for a sign-in provider you trust; otherwise
            don't test this definition.
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}

export function VersionsTable({
  site,
  versions,
  accounts,
  onEdit,
  onSignIn,
}: {
  site: Site;
  versions: SiteAuthVersion[];
  accounts: SiteAccount[];
  onEdit: (v: SiteAuthVersion) => void;
  onSignIn: (accountId: string, versionId: string) => void;
}) {
  const invalidate = useSiteInvalidate(site.id);
  const [shown, setShown] = useState<string | null>(null);
  const [forcing, setForcing] = useState<SiteAuthVersion | null>(null);
  const activate = useMutation({
    mutationFn: ({ v, force }: { v: SiteAuthVersion; force?: boolean }) =>
      client.sites.activateVersion({ id: site.id, versionId: v.id, force }),
    onSuccess: async (v) => {
      toast.success(`v${v.version} is now used for sign-ins`);
      setForcing(null);
      await invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (v: SiteAuthVersion) =>
      client.sites.deleteVersion({ id: site.id, versionId: v.id }),
    onSuccess: async () => {
      toast.success("Draft deleted");
      await invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (versions.length === 0) {
    return (
      <p className="text-muted-foreground px-4 text-sm">
        No definitions yet. Inspect the website to draft one, or write one.
      </p>
    );
  }
  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">Version</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>From</TableHead>
            <TableHead>Note</TableHead>
            <TableHead>Created</TableHead>
            <TableHead className="pr-4" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {versions.map((v) => (
            <VersionRow
              key={v.id}
              v={v}
              site={site}
              open={shown === v.id}
              onToggle={() => setShown(shown === v.id ? null : v.id)}
              accounts={accounts}
              onEdit={() => onEdit(v)}
              onSignIn={(accountId) => onSignIn(accountId, v.id)}
              onActivate={() => (v.status === "draft" ? setForcing(v) : activate.mutate({ v }))}
              onDelete={() => remove.mutate(v)}
            />
          ))}
        </TableBody>
      </Table>
      <ConfirmDialog
        open={!!forcing}
        onOpenChange={(o) => !o && setForcing(null)}
        title={`Use v${forcing?.version} without testing it?`}
        confirmLabel="Use it anyway"
        pending={activate.isPending}
        onConfirm={() => forcing && activate.mutate({ v: forcing, force: true })}
      >
        No sign-in has worked with this draft yet. Testing it is a sign-in with one of the accounts
        (from its menu); a draft that works becomes the one in use by itself when there's none.
      </ConfirmDialog>
    </>
  );
}

function VersionRow({
  v,
  site,
  open,
  onToggle,
  accounts,
  onEdit,
  onSignIn,
  onActivate,
  onDelete,
}: {
  v: SiteAuthVersion;
  site: Site;
  open: boolean;
  onToggle: () => void;
  accounts: SiteAccount[];
  onEdit: () => void;
  onSignIn: (accountId: string) => void;
  onActivate: () => void;
  onDelete: () => void;
}) {
  const statusTone =
    v.status === "active" ? "default" : v.status === "retired" ? "secondary" : "outline";
  return (
    <>
      <TableRow className="cursor-pointer" onClick={onToggle}>
        <TableCell className="pl-4 font-medium">v{v.version}</TableCell>
        <TableCell>
          <span className="flex items-center gap-1">
            <Badge variant={statusTone}>{v.status}</Badge>
            {v.issues.length > 0 && (
              <TriangleAlert className="size-3.5 text-amber-500" aria-label="Has problems" />
            )}
          </span>
        </TableCell>
        <TableCell>{VERSION_SOURCE_LABEL[v.source] ?? v.source}</TableCell>
        <TableCell className="text-muted-foreground max-w-72 truncate" title={v.note ?? undefined}>
          {v.note ?? "—"}
        </TableCell>
        <TableCell className="text-muted-foreground">{lastUsedLabel(v.createdAt)}</TableCell>
        <TableCell className="pr-4 text-right" onClick={(e) => e.stopPropagation()}>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button size="icon-sm" variant="ghost" aria-label={`v${v.version} actions`} />
              }
            >
              <Ellipsis />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {accounts.map((a) => (
                <DropdownMenuItem
                  key={a.account.id}
                  disabled={v.issues.length > 0 || !!a.activeRunId}
                  onClick={() => onSignIn(a.account.id)}
                >
                  Sign in {a.account.label} with v{v.version}
                </DropdownMenuItem>
              ))}
              {accounts.length > 0 && <DropdownMenuSeparator />}
              <DropdownMenuItem onClick={onEdit}>Edit as a new draft</DropdownMenuItem>
              {v.status !== "active" && (
                <DropdownMenuItem disabled={v.issues.length > 0} onClick={onActivate}>
                  Use for sign-ins
                </DropdownMenuItem>
              )}
              {v.status === "draft" && (
                <DropdownMenuItem variant="destructive" onClick={onDelete}>
                  Delete draft
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </TableCell>
      </TableRow>
      {open && (
        <TableRow>
          <TableCell colSpan={6} className="bg-muted/30 px-4 py-3 whitespace-normal">
            {v.issues.length > 0 && (
              <ul className="text-destructive mb-2 grid gap-0.5 text-sm">
                {v.issues.map((i, n) => (
                  <li key={n}>
                    {i.path ? <code>{i.path}</code> : null} {i.message}
                  </li>
                ))}
              </ul>
            )}
            <DefinitionSummary site={site} definition={v.definition} />
            {v.testedAt && (
              <p className="text-muted-foreground mt-2 text-xs">
                Signed in successfully {new Date(v.testedAt).toLocaleString()}.
              </p>
            )}
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

// ---------- Accounts and sessions ----------

export function AccountsTable({
  site,
  accounts,
  canRun,
  onSignIn,
  onEdit,
  onOpenRun,
}: {
  site: Site;
  accounts: SiteAccount[];
  canRun: boolean;
  onSignIn: (accountId: string, mode: "auto" | "manual") => void;
  onEdit: (account: Account) => void;
  onOpenRun: (runId: string) => void;
}) {
  const invalidate = useSiteInvalidate(site.id);
  const check = useMutation({
    mutationFn: (accountId: string) => client.sites.checkSession({ id: site.id, accountId }),
    onSuccess: async (a) => {
      const s = a.session;
      if (s?.status === "authenticated") toast.success("Still signed in");
      else toast.warning(s?.checkError ?? "The session doesn't work any more");
      await invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const forget = useMutation({
    mutationFn: (accountId: string) => client.sites.forgetSession({ id: site.id, accountId }),
    onSuccess: async () => {
      toast.success("Session forgotten");
      await invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (accountId: string) => client.accounts.delete({ id: accountId }),
    onSuccess: async () => {
      toast.success("Account deleted");
      await invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const [deleting, setDeleting] = useState<Account | null>(null);

  if (accounts.length === 0) {
    return <p className="text-muted-foreground px-4 text-sm">No accounts yet.</p>;
  }
  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">Account</TableHead>
            <TableHead>Session</TableHead>
            <TableHead>Signed in</TableHead>
            <TableHead>Checked</TableHead>
            <TableHead className="pr-4" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {accounts.map(({ account, session, activeRunId }) => (
            <TableRow key={account.id}>
              <TableCell className="pl-4">
                <div className="font-medium">{account.label}</div>
                <div className="text-muted-foreground text-xs">{account.hint}</div>
              </TableCell>
              <TableCell>
                {activeRunId ? (
                  <button type="button" onClick={() => onOpenRun(activeRunId)}>
                    <Badge variant="outline">Signing in…</Badge>
                  </button>
                ) : session ? (
                  <span title={session.checkError ?? undefined}>
                    <Badge variant={sessionTone(session.status)}>
                      {SESSION_LABEL[session.status]}
                    </Badge>
                  </span>
                ) : (
                  <Badge variant="secondary">Not signed in</Badge>
                )}
              </TableCell>
              <TableCell
                className="text-muted-foreground"
                title={session ? new Date(session.authenticatedAt).toLocaleString() : undefined}
              >
                {session ? lastUsedLabel(session.authenticatedAt) : "—"}
              </TableCell>
              <TableCell className="text-muted-foreground" title={session?.checkError ?? undefined}>
                {session?.checkedAt ? lastUsedLabel(session.checkedAt) : "—"}
              </TableCell>
              <TableCell className="pr-4 text-right">
                <span className="flex justify-end gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canRun || !!activeRunId || !site.activeVersion}
                    title={
                      site.activeVersion ? undefined : "Test a definition first (from its menu)"
                    }
                    onClick={() => onSignIn(account.id, "auto")}
                  >
                    <LogIn /> Sign in
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`${account.label} actions`}
                        />
                      }
                    >
                      <Ellipsis />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        disabled={!canRun || !!activeRunId || !site.activeVersion}
                        onClick={() => onSignIn(account.id, "manual")}
                      >
                        <Hand /> Sign in by hand
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={!session || check.isPending}
                        onClick={() => check.mutate(account.id)}
                      >
                        Check the session now
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={!session}
                        onClick={() => forget.mutate(account.id)}
                      >
                        Forget the session
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onClick={() => onEdit(account)}>Edit</DropdownMenuItem>
                      <DropdownMenuItem variant="destructive" onClick={() => setDeleting(account)}>
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete ${deleting?.label}?`}
        confirmLabel="Delete"
        destructive
        pending={remove.isPending}
        onConfirm={() => {
          if (deleting) remove.mutate(deleting.id);
          setDeleting(null);
        }}
      >
        Its credentials and session are deleted. Imports and lookups using it stop working.
      </ConfirmDialog>
    </>
  );
}

// ---------- Runs ----------

function runLabel(r: SiteRunSummary): string {
  switch (r.kind) {
    case "inspect":
      return "Inspection";
    case "record":
      return "Recording";
    case "test":
      return "Capability test";
    default:
      return r.mode === "manual" ? "Sign-in by hand" : "Sign-in";
  }
}

type RecordedCandidate = {
  label: string;
  key: string;
  version: number | null;
  effect: string;
  error: string | null;
};

export function RunsList({
  runs,
  onOpen,
}: {
  runs: SiteRunSummary[];
  onOpen: (id: string) => void;
}) {
  if (runs.length === 0) return <p className="text-muted-foreground px-4 text-sm">No runs yet.</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="pl-4">Run</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Account</TableHead>
          <TableHead>Started</TableHead>
          <TableHead className="pr-4">Error</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {runs.map((r) => (
          <TableRow key={r.id} className="cursor-pointer" onClick={() => onOpen(r.id)}>
            <TableCell className="pl-4">
              {runLabel(r)}
              {r.authVersion !== null && (
                <span className="text-muted-foreground"> · v{r.authVersion}</span>
              )}
            </TableCell>
            <TableCell>
              <Badge variant={runTone(r.status)}>{r.status}</Badge>
            </TableCell>
            <TableCell>{r.accountLabel ?? "—"}</TableCell>
            <TableCell
              className="text-muted-foreground"
              title={new Date(r.createdAt).toLocaleString()}
            >
              {lastUsedLabel(r.createdAt)}
            </TableCell>
            <TableCell
              className="text-destructive max-w-80 truncate pr-4"
              title={r.error ?? undefined}
            >
              {r.error ?? ""}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** A run as it happens: what it's doing, what it waits for, the browser's last screenshot. */
export function RunView({
  site,
  runId,
  aiAvailable,
  onClose,
}: {
  site: Site;
  runId: string;
  aiAvailable: boolean;
  onClose: () => void;
}) {
  const invalidate = useSiteInvalidate(site.id);
  const run = useQuery({
    ...orpc.sites.run.queryOptions({ input: { runId } }),
    refetchInterval: (q) => (q.state.data && !isActiveRun(q.state.data.status) ? false : 1_500),
  });
  const [wasActive, setWasActive] = useState(true);
  const r = run.data;
  if (r && wasActive && !isActiveRun(r.status)) {
    setWasActive(false);
    void invalidate();
  }
  const control = useMutation({
    mutationFn: (action: "confirm" | "cancel") => client.sites.controlRun({ runId, action }),
    onSuccess: async () => {
      await run.refetch();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const propose = useMutation({
    mutationFn: () => client.sites.propose({ id: site.id, runId }),
    onSuccess: async (v) => {
      toast.success(`AI drafted v${v.version}: ${v.note ?? ""}`);
      await invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const proposeCapability = useMutation({
    mutationFn: (args: { runId?: string; versionId?: string }) =>
      client.sites.proposeCapability({ id: site.id, ...args }),
    onSuccess: async (vs) => {
      toast.success(
        `AI drafted ${vs.map((v) => `${v.key} v${v.version}`).join(", ")}; test to make active`,
      );
      await invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (run.isError) return <p className="text-destructive text-sm">{run.error.message}</p>;
  if (!r) return <p className="text-muted-foreground text-sm">Loading…</p>;
  const active = isActiveRun(r.status);
  const obs = r.observations as {
    key?: string;
    version?: number;
    output?: unknown;
    candidates?: RecordedCandidate[];
  };
  const title =
    r.kind === "inspect"
      ? "Inspection"
      : r.kind === "test"
        ? `Test of ${obs.key ?? "a capability"}${obs.version ? ` v${obs.version}` : ""}`
        : `${runLabel(r)}${r.accountLabel ? `: ${r.accountLabel}` : ""}`;
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">{title}</h3>
        <Badge variant={runTone(r.status)}>{r.status}</Badge>
        {r.authVersion !== null && (
          <span className="text-muted-foreground text-sm">v{r.authVersion}</span>
        )}
        <span className="ml-auto flex gap-2">
          {active && (
            <Button
              size="sm"
              variant="outline"
              disabled={control.isPending}
              onClick={() => control.mutate("cancel")}
            >
              Cancel
            </Button>
          )}
          {!active && r.kind === "record" && r.status === "succeeded" && aiAvailable && (
            <Button
              size="sm"
              variant="outline"
              disabled={proposeCapability.isPending}
              onClick={() => proposeCapability.mutate({ runId })}
            >
              {proposeCapability.isPending ? "Asking…" : "Ask AI for drafts"}
            </Button>
          )}
          {!active &&
            r.kind === "test" &&
            r.status === "failed" &&
            r.capabilityVersionId &&
            aiAvailable && (
              <Button
                size="sm"
                variant="outline"
                disabled={proposeCapability.isPending}
                onClick={() => proposeCapability.mutate({ versionId: r.capabilityVersionId! })}
              >
                {proposeCapability.isPending ? "Asking…" : "Ask AI to fix it"}
              </Button>
            )}
          {!active && r.kind === "login" && r.status === "failed" && aiAvailable && (
            <Button
              size="sm"
              variant="outline"
              disabled={propose.isPending}
              onClick={() => propose.mutate()}
            >
              {propose.isPending ? "Asking…" : "Ask AI to fix the definition"}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onClose}>
            Close
          </Button>
        </span>
      </div>
      {r.status === "waiting" && (
        <Alert>
          <Hand />
          <AlertTitle>Your turn</AlertTitle>
          <AlertDescription className="grid gap-2">
            <span>{r.waitingFor}</span>
            <span className="text-muted-foreground text-xs">
              {r.kind === "record"
                ? "Use the browser window the bridge opened on your computer. Everything you do on the site is recorded until you press Done."
                : "Use the browser window the bridge opened on your computer. The run carries on by itself once you're signed in; if it doesn't notice, tell it."}
            </span>
            <Button
              size="sm"
              className="justify-self-start"
              disabled={control.isPending}
              onClick={() => control.mutate("confirm")}
            >
              {r.kind === "record" ? "Done" : "I've signed in"}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {r.error && (
        <Alert variant="destructive">
          <AlertDescription className="break-words">{r.error}</AlertDescription>
        </Alert>
      )}
      {r.kind === "record" && obs.candidates && (
        <div className="grid gap-1 text-sm">
          <h4 className="font-medium">Drafted from the recording</h4>
          {obs.candidates.length === 0 ? (
            <p className="text-muted-foreground">
              No same-site JSON, GraphQL or form request: a browser capability may fit.
            </p>
          ) : (
            <ul className="grid gap-1">
              {obs.candidates.map((c, i) => (
                <li key={i} className={c.error ? "text-destructive" : undefined}>
                  <code>{c.key}</code>
                  {c.version !== null && ` v${c.version}`} · {c.effect} · {c.label}
                  {c.error && `: ${c.error}`}
                </li>
              ))}
            </ul>
          )}
          <p className="text-muted-foreground text-xs">
            Drafts are listed under Capabilities: test one to make it active.
          </p>
        </div>
      )}
      {r.kind === "test" && r.status === "succeeded" && obs.output !== undefined && (
        <div className="grid gap-1 text-sm">
          <h4 className="font-medium">Output</h4>
          <JsonBlock value={obs.output} className="max-h-64" />
        </div>
      )}
      <div className="grid gap-3 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {r.screenshot ? (
          <figure className="grid gap-1">
            <img src={r.screenshot} alt="The bridge's browser" className="w-full border" />
            {r.url && (
              <figcaption className="text-muted-foreground truncate text-xs">{r.url}</figcaption>
            )}
          </figure>
        ) : r.kind === "test" ? null : (
          <div className="text-muted-foreground grid place-items-center border p-8 text-sm">
            {active ? "Waiting for the browser…" : "No screenshot"}
          </div>
        )}
        <ol className="grid max-h-96 content-start gap-1 overflow-auto text-xs">
          {r.log.map((l, i) => (
            <li
              key={i}
              className={
                l.level === "error"
                  ? "text-destructive"
                  : l.level === "warn"
                    ? "text-amber-600"
                    : undefined
              }
            >
              <span className="text-muted-foreground tabular-nums">
                {new Date(l.at).toLocaleTimeString()}{" "}
              </span>
              {l.message}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
