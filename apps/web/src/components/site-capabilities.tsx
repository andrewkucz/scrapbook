/**
 * Site capabilities (ADR 0035): the operations a website offers once signed in, as versioned
 * definitions. Record a task to draft them, test a version with an account, activate it, and
 * repair one that drifted.
 */
import type { Site, SiteAccount, SiteCapability, SiteCapabilityVersion } from "@scrapbook/contract";
import { Alert, AlertDescription } from "@scrapbook/ui/components/alert";
import { Badge } from "@scrapbook/ui/components/badge";
import { Button } from "@scrapbook/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import { Checkbox } from "@scrapbook/ui/components/checkbox";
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
import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { Textarea } from "@scrapbook/ui/components/textarea";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Circle, Ellipsis, FileCode, Play } from "lucide-react";
import { Fragment, useState } from "react";
import { toast } from "sonner";

import { lastUsedLabel } from "@/lib/agents";
import { errorMessage } from "@/lib/errors";
import { VERSION_SOURCE_LABEL, exampleCapability } from "@/lib/sites";
import { client, orpc } from "@/utils/orpc";

import { ConfirmDialog } from "./confirm-dialog";
import { JsonBlock } from "./json-block";
import { useSiteInvalidate } from "./sites";

const EFFECT_TONE = { read: "secondary", write: "outline", destructive: "destructive" } as const;

const STATUS_LABEL: Record<SiteCapabilityVersion["status"], string> = {
  draft: "Draft",
  tested: "Tested",
  active: "Active",
  retired: "Retired",
};

/** The input a test starts from: the last fixture's, or the input schema's defaults. */
function sampleInput(v: SiteCapabilityVersion): string {
  const def = v.definition as {
    fixtures?: { input?: unknown }[];
    input?: { properties?: Record<string, { default?: unknown }> };
  };
  const fromFixture = def.fixtures?.[0]?.input;
  if (fromFixture && typeof fromFixture === "object") return JSON.stringify(fromFixture, null, 2);
  const out: Record<string, unknown> = {};
  for (const [k, p] of Object.entries(def.input?.properties ?? {})) {
    out[k] = p.default ?? "";
  }
  return JSON.stringify(out, null, 2);
}

const signedIn = (accounts: SiteAccount[]) =>
  accounts.filter((a) => a.session?.status === "authenticated");

export function CapabilitiesCard({
  site,
  accounts,
  connected,
  aiAvailable,
  onOpenRun,
}: {
  site: Site;
  accounts: SiteAccount[];
  connected: boolean;
  aiAvailable: boolean;
  onOpenRun: (runId: string) => void;
}) {
  const { data: capabilities } = useSuspenseQuery(
    orpc.sites.capabilities.queryOptions({ input: { id: site.id } }),
  );
  const invalidate = useSiteInvalidate(site.id);
  const [recording, setRecording] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [testing, setTesting] = useState<SiteCapabilityVersion | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<SiteCapabilityVersion | null>(null);
  const [forcing, setForcing] = useState<SiteCapabilityVersion | null>(null);
  const [curl, setCurl] = useState<string | null>(null);

  const done = (message: string) => async () => {
    toast.success(message);
    await invalidate();
  };
  const activate = useMutation({
    mutationFn: (args: { versionId: string; force?: boolean }) =>
      client.sites.activateCapability({ id: site.id, ...args }),
    onSuccess: (v) => done(`v${v.version} of ${v.key} is active`)(),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const retire = useMutation({
    mutationFn: (versionId: string) => client.sites.retireCapability({ id: site.id, versionId }),
    onSuccess: (v) =>
      done(`Retired ${v.key}: its action is gone until another version is active`)(),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (versionId: string) => client.sites.deleteCapability({ id: site.id, versionId }),
    onSuccess: done("Version deleted"),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const repair = useMutation({
    mutationFn: (versionId: string) => client.sites.proposeCapability({ id: site.id, versionId }),
    onSuccess: (vs) =>
      done(`AI drafted v${vs[0]?.version} of ${vs[0]?.key}; test it to make it active`)(),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const copyCurl = useMutation({
    mutationFn: async (v: SiteCapabilityVersion) => {
      const r = await client.sites.capabilityCurl({
        id: site.id,
        versionId: v.id,
        input: JSON.parse(sampleInput(v)) as Record<string, unknown>,
      });
      if (!r.curl) throw new Error(r.error ?? "No request");
      return r.curl;
    },
    onSuccess: setCurl,
    onError: (e) => toast.error(errorMessage(e)),
  });

  const degraded = capabilities.filter((c) => c.active?.health === "degraded");

  return (
    <Card>
      <CardHeader>
        <CardTitle>Capabilities</CardTitle>
        <CardDescription>
          What the site can do once signed in: searches, lists, forms. Active ones are actions for
          sends, importers and lookups. Record a task once to draft them.
        </CardDescription>
        <CardAction className="flex flex-wrap gap-2">
          <Button size="sm" disabled={!connected} onClick={() => setRecording(true)}>
            <Circle className="fill-current" /> Record a task
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setEditing(exampleCapability(site.startUrl))}
          >
            <FileCode /> Write one
          </Button>
        </CardAction>
      </CardHeader>
      {degraded.length > 0 && (
        <CardContent>
          <Alert variant="destructive">
            <AlertDescription>
              {degraded.map((c) => c.name).join(", ")} stopped working the way{" "}
              {degraded.length === 1 ? "it" : "they"} did: the site may have changed. Test again,
              edit, or ask AI to fix.
            </AlertDescription>
          </Alert>
        </CardContent>
      )}
      <CardContent className="px-0">
        {capabilities.length === 0 ? (
          <p className="text-muted-foreground px-4 text-sm">
            None yet. Record a task (search, open a list, submit a form) and the hub drafts
            capabilities from the requests it makes.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Capability</TableHead>
                <TableHead>Does</TableHead>
                <TableHead>In use</TableHead>
                <TableHead>Last worked</TableHead>
                <TableHead className="pr-4" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {capabilities.map((c) => {
                const shown = c.active ?? c.versions[0]!;
                const expanded = open === c.key;
                return (
                  <Fragment key={c.key}>
                    <TableRow>
                      <TableCell className="pl-4">
                        <button
                          type="button"
                          className="flex items-start gap-1 text-left"
                          onClick={() => setOpen(expanded ? null : c.key)}
                          aria-expanded={expanded}
                        >
                          {expanded ? (
                            <ChevronDown className="mt-0.5 size-4 shrink-0" />
                          ) : (
                            <ChevronRight className="mt-0.5 size-4 shrink-0" />
                          )}
                          <span>
                            <span className="font-medium">{c.name}</span>
                            <code className="text-muted-foreground block text-xs">{c.key}</code>
                          </span>
                        </button>
                      </TableCell>
                      <TableCell>
                        <span className="flex flex-wrap gap-1">
                          <Badge variant={EFFECT_TONE[c.effect]}>{c.effect}</Badge>
                          <Badge variant="secondary">{c.kind}</Badge>
                        </span>
                      </TableCell>
                      <TableCell>
                        {c.active ? (
                          <span
                            className="flex flex-wrap items-center gap-1"
                            title={c.active.healthError ?? undefined}
                          >
                            <span>v{c.active.version}</span>
                            {c.active.health === "degraded" && (
                              <Badge variant="destructive">Degraded</Badge>
                            )}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">
                            None · {c.versions.length} version{c.versions.length === 1 ? "" : "s"}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {c.active?.lastOkAt ? lastUsedLabel(c.active.lastOkAt) : "—"}
                      </TableCell>
                      <TableCell className="pr-4 text-right">
                        <span className="flex justify-end gap-1">
                          <Button size="sm" variant="outline" onClick={() => setTesting(shown)}>
                            <Play /> Test
                          </Button>
                          <DropdownMenu>
                            <DropdownMenuTrigger
                              render={
                                <Button
                                  size="icon-sm"
                                  variant="ghost"
                                  aria-label={`${c.name} actions`}
                                />
                              }
                            >
                              <Ellipsis />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem
                                onClick={() =>
                                  setEditing(JSON.stringify(shown.definition, null, 2))
                                }
                              >
                                Edit as a new version
                              </DropdownMenuItem>
                              {c.kind === "http" && (
                                <DropdownMenuItem onClick={() => copyCurl.mutate(shown)}>
                                  Show as curl
                                </DropdownMenuItem>
                              )}
                              {aiAvailable && c.active && (
                                <DropdownMenuItem
                                  disabled={repair.isPending}
                                  onClick={() => repair.mutate(c.active!.id)}
                                >
                                  Ask AI to fix
                                </DropdownMenuItem>
                              )}
                              {c.active && (
                                <>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem
                                    variant="destructive"
                                    onClick={() => retire.mutate(c.active!.id)}
                                  >
                                    Retire
                                  </DropdownMenuItem>
                                </>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </span>
                      </TableCell>
                    </TableRow>
                    {expanded && (
                      <TableRow className="hover:bg-transparent">
                        <TableCell colSpan={5} className="bg-muted/30 px-4">
                          <CapabilityDetail
                            capability={c}
                            aiAvailable={aiAvailable}
                            onTest={setTesting}
                            onEdit={(v) => setEditing(JSON.stringify(v.definition, null, 2))}
                            onActivate={(v) =>
                              v.status === "tested"
                                ? activate.mutate({ versionId: v.id })
                                : setForcing(v)
                            }
                            onDelete={setDeleting}
                            onRepair={(v) => repair.mutate(v.id)}
                            onOpenRun={onOpenRun}
                          />
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>

      <RecordDialog
        site={site}
        accounts={accounts}
        aiAvailable={aiAvailable}
        open={recording}
        onOpenChange={setRecording}
        onStarted={onOpenRun}
      />
      <CapabilityDialog
        site={site}
        initial={editing ?? ""}
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
      />
      {testing && (
        <TestDialog
          key={testing.id}
          site={site}
          version={testing}
          accounts={accounts}
          connected={connected}
          onOpenChange={(o) => !o && setTesting(null)}
          onRun={onOpenRun}
        />
      )}
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete v${deleting?.version} of ${deleting?.key}?`}
        confirmLabel="Delete"
        destructive
        pending={remove.isPending}
        onConfirm={() => {
          if (deleting) remove.mutate(deleting.id);
          setDeleting(null);
        }}
      >
        The version and its fixtures are deleted.
      </ConfirmDialog>
      <ConfirmDialog
        open={!!forcing}
        onOpenChange={(o) => !o && setForcing(null)}
        title={`Activate untested v${forcing?.version}?`}
        confirmLabel="Activate"
        pending={activate.isPending}
        onConfirm={() => {
          if (forcing) activate.mutate({ versionId: forcing.id, force: true });
          setForcing(null);
        }}
      >
        It hasn't worked yet. Sends, imports and lookups using {forcing?.key} switch to it now.
      </ConfirmDialog>
      <Dialog open={curl !== null} onOpenChange={(o) => !o && setCurl(null)}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>As curl</DialogTitle>
            <DialogDescription>
              Session cookies are $SESSION_COOKIES and prelude values $PRELUDE_*: set them before
              running it.
            </DialogDescription>
          </DialogHeader>
          <JsonBlock value={curl} />
          <DialogFooter>
            <Button
              onClick={() =>
                void navigator.clipboard.writeText(curl ?? "").then(
                  () => toast.success("Copied"),
                  () => toast.error("The clipboard refused"),
                )
              }
            >
              Copy
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

/** A capability's versions and what it does, under its row. */
function CapabilityDetail({
  capability,
  aiAvailable,
  onTest,
  onEdit,
  onActivate,
  onDelete,
  onRepair,
  onOpenRun,
}: {
  capability: SiteCapability;
  aiAvailable: boolean;
  onTest: (v: SiteCapabilityVersion) => void;
  onEdit: (v: SiteCapabilityVersion) => void;
  onActivate: (v: SiteCapabilityVersion) => void;
  onDelete: (v: SiteCapabilityVersion) => void;
  onRepair: (v: SiteCapabilityVersion) => void;
  onOpenRun: (runId: string) => void;
}) {
  const c = capability;
  return (
    <div className="grid gap-3 py-2 text-sm">
      {c.description && <p>{c.description}</p>}
      <p className="text-muted-foreground text-xs">
        Action <code>{c.actionId}</code>
      </p>
      {c.active?.health === "degraded" && (
        <Alert variant="destructive">
          <AlertDescription className="grid gap-1 break-words">
            <span>{c.active.healthError}</span>
            {c.active.healthShape != null && (
              <JsonBlock value={c.active.healthShape} className="max-h-40" />
            )}
            {aiAvailable && (
              <Button
                size="sm"
                variant="outline"
                className="justify-self-start"
                onClick={() => onRepair(c.active!)}
              >
                Ask AI to fix
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
      <ul className="grid gap-2">
        {c.versions.map((v) => (
          <li key={v.id} className="flex flex-wrap items-center gap-2 border-b pb-2 last:border-0">
            <span className="font-medium tabular-nums">v{v.version}</span>
            <Badge variant={v.status === "active" ? "default" : "secondary"}>
              {STATUS_LABEL[v.status]}
            </Badge>
            <span className="text-muted-foreground text-xs">
              {VERSION_SOURCE_LABEL[v.source] ?? v.source} · {lastUsedLabel(v.createdAt)}
              {v.note ? ` · ${v.note}` : ""}
            </span>
            {v.issues.length > 0 && (
              <span
                className="text-destructive text-xs"
                title={v.issues.map((i) => i.message).join("\n")}
              >
                {v.issues[0]!.message}
              </span>
            )}
            <span className="ml-auto flex gap-1">
              {v.testRunId && (
                <Button size="sm" variant="ghost" onClick={() => onOpenRun(v.testRunId!)}>
                  Last test
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => onTest(v)}>
                Test
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onEdit(v)}>
                Edit
              </Button>
              {v.status !== "active" && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={v.issues.length > 0}
                  onClick={() => onActivate(v)}
                >
                  Activate
                </Button>
              )}
              {v.status !== "active" && (
                <Button size="sm" variant="ghost" onClick={() => onDelete(v)}>
                  Delete
                </Button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AccountSelect({
  id,
  accounts,
  value,
  onChange,
}: {
  id: string;
  accounts: SiteAccount[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <NativeSelect id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <NativeSelectOption value="">Not signed in</NativeSelectOption>
      {signedIn(accounts).map((a) => (
        <NativeSelectOption key={a.account.id} value={a.account.id}>
          {a.account.label}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

/** Starts a recording: the bridge opens the site, signed in, and the person does the task. */
function RecordDialog({
  site,
  accounts,
  aiAvailable,
  open,
  onOpenChange,
  onStarted,
}: {
  site: Site;
  accounts: SiteAccount[];
  aiAvailable: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStarted: (runId: string) => void;
}) {
  const invalidate = useSiteInvalidate(site.id);
  const [accountId, setAccountId] = useState(signedIn(accounts)[0]?.account.id ?? "");
  const [url, setUrl] = useState(site.startUrl);
  const [useAi, setUseAi] = useState(aiAvailable);
  const [error, setError] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: () =>
      client.sites.record({
        id: site.id,
        accountId: accountId || null,
        url: url.trim() || null,
        useAi,
      }),
    onMutate: () => setError(null),
    onSuccess: async (r) => {
      onStarted(r.id);
      onOpenChange(false);
      await invalidate();
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Record a task</DialogTitle>
          <DialogDescription>
            The bridge opens {site.name} in its browser window. Do the task once (search, open a
            list, submit a form), then press Done here. Requests on the site's domains are recorded,
            with session values and passwords removed.
          </DialogDescription>
        </DialogHeader>
        {error && (
          <Alert variant="destructive">
            <AlertDescription className="break-words">{error}</AlertDescription>
          </Alert>
        )}
        <div className="grid gap-1">
          <Label htmlFor="record-account">Signed in as</Label>
          <AccountSelect
            id="record-account"
            accounts={accounts}
            value={accountId}
            onChange={setAccountId}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="record-url">Start on</Label>
          <Input id="record-url" value={url} onChange={(e) => setUrl(e.target.value)} />
        </div>
        {aiAvailable && (
          <Label className="flex items-center gap-2 font-normal">
            <Checkbox checked={useAi} onCheckedChange={(v) => setUseAi(v === true)} />
            Also ask AI for drafts (it sees request shapes and short samples, never the session)
          </Label>
        )}
        <DialogFooter>
          <Button disabled={start.isPending} onClick={() => start.mutate()}>
            Start recording
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Runs a version once with an account; writes need a confirmation. */
function TestDialog({
  site,
  version,
  accounts,
  connected,
  onOpenChange,
  onRun,
}: {
  site: Site;
  version: SiteCapabilityVersion;
  accounts: SiteAccount[];
  connected: boolean;
  onOpenChange: (open: boolean) => void;
  onRun: (runId: string) => void;
}) {
  const invalidate = useSiteInvalidate(site.id);
  const def = version.definition as {
    name?: string;
    effect?: string;
    execution?: { kind?: string };
  };
  const writes = def.effect === "write" || def.effect === "destructive";
  const browser = def.execution?.kind === "browser";
  const [accountId, setAccountId] = useState(signedIn(accounts)[0]?.account.id ?? "");
  const [text, setText] = useState(sampleInput(version));
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const test = useMutation({
    mutationFn: () => {
      let input: Record<string, unknown>;
      try {
        input = JSON.parse(text || "{}") as Record<string, unknown>;
      } catch {
        throw new Error("The input isn't valid JSON");
      }
      return client.sites.testCapability({
        id: site.id,
        versionId: version.id,
        accountId: accountId || null,
        input,
        confirm: writes ? confirm : undefined,
      });
    },
    onMutate: () => setError(null),
    onSuccess: async (r) => {
      if (r.status === "succeeded") toast.success(`v${version.version} works`);
      else toast.error(r.error ?? "The test failed");
      onRun(r.id);
      onOpenChange(false);
      await invalidate();
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Test {def.name ?? version.key} v{version.version}
          </DialogTitle>
          <DialogDescription>
            Runs it once on {site.name}. If it works and its output fits, the redacted response is
            kept as a fixture and the version can become active.
          </DialogDescription>
        </DialogHeader>
        {error && (
          <Alert variant="destructive">
            <AlertDescription className="break-words">{error}</AlertDescription>
          </Alert>
        )}
        {browser && !connected && (
          <Alert>
            <AlertDescription>This one runs in the bridge, which isn't connected.</AlertDescription>
          </Alert>
        )}
        <div className="grid gap-1">
          <Label htmlFor="test-account">Account</Label>
          <AccountSelect
            id="test-account"
            accounts={accounts}
            value={accountId}
            onChange={setAccountId}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="test-input">Input</Label>
          <Textarea
            id="test-input"
            className="h-40 font-mono text-xs"
            spellCheck={false}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        {writes && (
          <Label className="flex items-start gap-2 font-normal">
            <Checkbox checked={confirm} onCheckedChange={(v) => setConfirm(v === true)} />
            <span>
              This is a {def.effect} capability: the test changes real data on {site.name}. Run it
              with this input.
            </span>
          </Label>
        )}
        <DialogFooter>
          <Button
            disabled={test.isPending || (writes && !confirm) || (browser && !connected)}
            onClick={() => test.mutate()}
          >
            {test.isPending ? "Running…" : "Run the test"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Edits a definition as JSON; saving makes a new draft of its key. */
function CapabilityDialog({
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
  const [shown, setShown] = useState(initial);
  if (open && initial !== shown) {
    setShown(initial);
    setText(initial);
    setError(null);
  }
  const save = useMutation({
    mutationFn: () => {
      let definition: Record<string, unknown>;
      try {
        definition = JSON.parse(text) as Record<string, unknown>;
      } catch {
        throw new Error("That isn't valid JSON");
      }
      return client.sites.saveCapability({ id: site.id, definition, note: note.trim() || null });
    },
    onMutate: () => setError(null),
    onSuccess: async (v) => {
      toast.success(`Saved ${v.key} v${v.version} as a draft; test it`);
      await invalidate();
      onOpenChange(false);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Capability definition</DialogTitle>
          <DialogDescription>
            <code>http</code> capabilities are a request template (<code>{"{{input.x}}"}</code>)
            with JSONata for the body and output; <code>browser</code> ones are steps ending in{" "}
            <code>extract</code>. URLs stay on {site.domains.join(", ")}. The session supplies
            cookies: never put them here.
          </DialogDescription>
        </DialogHeader>
        {error && (
          <Alert variant="destructive">
            <AlertDescription className="break-words">{error}</AlertDescription>
          </Alert>
        )}
        <Textarea
          aria-label="Capability JSON"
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
