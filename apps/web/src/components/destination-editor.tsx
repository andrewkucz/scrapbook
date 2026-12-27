import type { Action, Connector, Destination } from "@scrapbook/contract";
import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@scrapbook/ui/components/collapsible";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";
import { Switch } from "@scrapbook/ui/components/switch";
import { Textarea } from "@scrapbook/ui/components/textarea";
import { cn } from "@scrapbook/ui/lib/utils";
import {
  type QueryClient,
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight, Sparkles, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { isHttpUrl, schemaProperties } from "@/lib/integrations";
import { useDebounced } from "@/lib/use-debounced";
import { client, orpc } from "@/utils/orpc";

import { ActionList, PropertyList } from "./action-list";
import { EffectBadge, HttpMethod } from "./integration-badges";
import { JsonBlock } from "./json-block";

const providerOf = (actionId: string) => actionId.split(":")[1] ?? "";

type App = { id: string; name: string; provider: string; site: boolean; label: string };

/** Loads the actions of `actionId`'s connector so the editor renders it on the server too. */
export async function prefetchActions(
  queryClient: QueryClient,
  connectors: Connector[],
  actionId: string | undefined,
) {
  const connector = actionId && connectors.find((c) => c.provider === providerOf(actionId));
  if (!connector) return;
  await queryClient
    .ensureQueryData(orpc.connectors.actions.queryOptions({ input: { id: connector.id } }))
    .catch(() => undefined);
}

/**
 * Create (no `destination`) or edit a destination: an action, an optional account, a JSONata
 * mapping from `{url, record, workspace}` to the action's input, and a live preview of it.
 */
export function DestinationEditor({
  destination,
  initialActionId,
  initialTypeId,
}: {
  destination?: Destination;
  initialActionId?: string;
  initialTypeId?: string;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [name, setName] = useState(destination?.name ?? "");
  const [actionId, setActionId] = useState(destination?.actionId ?? initialActionId ?? "");
  const [accountId, setAccountId] = useState(destination?.accountId ?? "");
  const [typeId, setTypeId] = useState(destination?.typeId ?? initialTypeId ?? "");
  const [requireApproval, setRequireApproval] = useState(destination?.requireApproval ?? true);
  const [mapping, setMapping] = useState(destination?.mapping ?? "");
  const [resultMap, setResultMap] = useState(destination?.resultMap ?? "");
  const [error, setError] = useState<string | null>(null);

  const connectorList = useQuery(orpc.connectors.list.queryOptions());
  const sites = useQuery(orpc.sites.list.queryOptions({ input: {} }));
  // Apps are connectors, plus linked websites with active capabilities in Scrape Weaver (ADR 0038).
  const apps: App[] | undefined = connectorList.data && [
    ...connectorList.data.map((c) => ({
      id: c.id,
      name: c.name,
      provider: c.provider,
      site: false,
      label:
        c.kind === "webhook"
          ? "webhook"
          : `${c.actionCount} action${c.actionCount === 1 ? "" : "s"}`,
    })),
    ...(sites.data ?? [])
      .filter((s) => (s.live?.capabilities ?? 0) > 0)
      .map((s) => {
        const n = s.live?.capabilities ?? 0;
        return {
          id: s.id,
          name: s.name,
          provider: s.provider,
          site: true,
          label: `website, ${n} capabilit${n === 1 ? "y" : "ies"}`,
        };
      }),
  ];
  const provider = providerOf(actionId);
  const [pickedConnectorId, setConnectorId] = useState<string | null>(null);
  // Until one is picked: the chosen action's connector, else the first.
  const connectorId =
    pickedConnectorId ?? (apps?.find((c) => c.provider === provider) ?? apps?.[0])?.id ?? "";
  const connector = apps?.find((c) => c.id === connectorId);

  const actions = useQuery({
    ...orpc.connectors.actions.queryOptions({ input: { id: connectorId } }),
    enabled: !!connectorId,
  });
  const action = actions.data?.find((a) => a.id === actionId);
  const [picking, setPicking] = useState(!actionId);

  const accounts = useQuery({
    ...orpc.accounts.list.queryOptions({ input: { provider } }),
    enabled: !!provider,
  });
  const types = useQuery(orpc.types.list.queryOptions());

  const suggest = useMutation({
    mutationFn: (id: string) => client.destinations.suggestMapping({ actionId: id }),
    onSuccess: (r) => setMapping(r.mapping),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const chooseAction = (a: Action) => {
    if (providerOf(a.id) !== provider) setAccountId("");
    setActionId(a.id);
    setPicking(false);
    if (!name.trim()) setName(a.title);
    if (!mapping.trim()) suggest.mutate(a.id);
  };

  const save = useMutation({
    mutationFn: () => {
      const input = {
        name: name.trim(),
        actionId,
        accountId: accountId || null,
        typeId: typeId || null,
        requireApproval,
        mapping,
        resultMap: resultMap.trim() || null,
      };
      return destination
        ? client.destinations.update({ id: destination.id, ...input })
        : client.destinations.create(input);
    },
    onMutate: () => setError(null),
    onSuccess: async (saved) => {
      queryClient.setQueryData(orpc.destinations.get.queryKey({ input: { id: saved.id } }), saved);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.destinations.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.connectors.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.accounts.key() }),
      ]);
      toast.success(destination ? "Destination saved" : `Created ${saved.name}`);
      await navigate({ to: "/destinations/$destinationId", params: { destinationId: saved.id } });
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const canSave = !!name.trim() && !!actionId && !!mapping.trim() && !save.isPending;

  return (
    <form
      className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSave) save.mutate();
      }}
    >
      <div className="grid content-start gap-4">
        {error && (
          <Alert variant="destructive">
            <AlertTitle>Not saved</AlertTitle>
            <AlertDescription className="whitespace-pre-line">{error}</AlertDescription>
          </Alert>
        )}
        <div className="grid gap-1">
          <Label htmlFor="destination-name">Name</Label>
          <Input
            id="destination-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Save to my reading list"
          />
        </div>

        <Card size="sm">
          <CardHeader>
            <CardTitle>Action</CardTitle>
            <CardDescription>What the destination calls.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            {actionId && !picking && (
              <SelectedAction
                actionId={actionId}
                action={action}
                connectorName={connector?.name}
                loading={actions.isPending && !!connectorId}
                onChange={() => setPicking(true)}
              />
            )}
            {picking && (
              <>
                {apps?.length === 0 ? (
                  <p className="text-muted-foreground text-sm">
                    No apps yet. <Link to="/connectors/new">Add one</Link> first.
                  </p>
                ) : (
                  <div className="grid gap-1">
                    <Label htmlFor="destination-connector">App</Label>
                    <NativeSelect
                      id="destination-connector"
                      value={connectorId}
                      onChange={(e) => setConnectorId(e.target.value)}
                    >
                      {apps?.map((c) => (
                        <NativeSelectOption key={c.id} value={c.id}>
                          {c.name} ({c.label})
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </div>
                )}
                {actions.data && (
                  <ActionList
                    key={connectorId}
                    actions={actions.data}
                    selectedId={actionId}
                    onSelect={chooseAction}
                    writeOnlyByDefault
                    maxHeight="24rem"
                  />
                )}
                {actionId && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="justify-self-start"
                    onClick={() => setPicking(false)}
                  >
                    Keep the current action
                  </Button>
                )}
              </>
            )}
          </CardContent>
        </Card>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid content-start gap-1">
            <Label htmlFor="destination-account">Account</Label>
            <NativeSelect
              id="destination-account"
              className="w-full"
              value={accountId}
              disabled={!provider}
              onChange={(e) => setAccountId(e.target.value)}
            >
              <NativeSelectOption value="">No account (no credentials)</NativeSelectOption>
              {accounts.data?.map((a) => (
                <NativeSelectOption key={a.id} value={a.id}>
                  {a.label} · {a.hint}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <p className="text-muted-foreground text-xs">
              {connector ? (
                <>
                  Accounts for <code>{provider}</code>.{" "}
                  {connector.site ? (
                    <Link to="/sites/$siteId" params={{ siteId: connector.id }}>
                      Manage
                    </Link>
                  ) : (
                    <Link to="/connectors/$connectorId" params={{ connectorId: connector.id }}>
                      Manage
                    </Link>
                  )}
                </>
              ) : (
                "Pick an action first."
              )}
            </p>
          </div>
          <div className="grid content-start gap-1">
            <Label htmlFor="destination-type">Offer on records of type</Label>
            <NativeSelect
              id="destination-type"
              className="w-full"
              value={typeId}
              onChange={(e) => setTypeId(e.target.value)}
            >
              <NativeSelectOption value="">Any type</NativeSelectOption>
              {types.data?.map((t) => (
                <NativeSelectOption key={t.id} value={t.id}>
                  {t.icon ? `${t.icon} ` : ""}
                  {t.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <p className="text-muted-foreground text-xs">Where "Send to…" lists it.</p>
          </div>
        </div>

        <Label className="flex items-start gap-2 text-sm font-normal">
          <Switch checked={requireApproval} onCheckedChange={setRequireApproval} />
          <span className="grid gap-0.5">
            <span className="font-medium">Requires approval</span>
            <span className="text-muted-foreground text-xs">
              For automatic inbox decisions: ask in triage before calling the action. Sends you
              start yourself and triggers always go through.
            </span>
          </span>
        </Label>

        <MappingField
          mapping={mapping}
          onChange={setMapping}
          action={action}
          onSuggest={() => actionId && suggest.mutate(actionId)}
          suggesting={suggest.isPending}
        />

        <Collapsible defaultOpen={!!destination?.resultMap}>
          <CollapsibleTrigger className="group flex items-center gap-1 text-sm font-medium">
            <ChevronRight className="size-4 transition-transform group-data-[panel-open]:rotate-90" />
            Result mapping (optional)
          </CollapsibleTrigger>
          <CollapsibleContent className="grid gap-1 pt-2">
            <Textarea
              aria-label="Result mapping"
              className="h-24 font-mono text-xs"
              spellCheck={false}
              placeholder={'{"id": output.id, "url": output.url}'}
              value={resultMap}
              onChange={(e) => setResultMap(e.target.value)}
            />
            <p className="text-muted-foreground text-xs">
              JSONata over <code>{"{output, input, record, url}"}</code> that returns{" "}
              <code>{"{id, url}"}</code> for the item the action created; it's linked back to the
              record. Empty uses <code>output.id</code>.
            </p>
          </CollapsibleContent>
        </Collapsible>

        <div className="flex justify-end gap-2">
          {destination && (
            <Link
              to="/destinations/$destinationId"
              params={{ destinationId: destination.id }}
              className="text-muted-foreground self-center text-sm"
            >
              Cancel
            </Link>
          )}
          <Button type="submit" disabled={!canSave}>
            {destination ? "Save" : "Create destination"}
          </Button>
        </div>
      </div>

      <div className="lg:sticky lg:top-4 lg:self-start">
        <MappingPreview actionId={actionId} mapping={mapping} typeId={typeId} />
      </div>
    </form>
  );
}

function SelectedAction({
  actionId,
  action,
  connectorName,
  loading,
  onChange,
}: {
  actionId: string;
  action: Action | undefined;
  connectorName: string | undefined;
  loading: boolean;
  onChange: () => void;
}) {
  return (
    <div className="flex items-start gap-3">
      <div className="grid min-w-0 flex-1 gap-0.5">
        {action ? (
          <>
            <span className="flex items-center gap-2">
              {action.http && <HttpMethod method={action.http.method} />}
              <code className="truncate text-xs">{action.http?.path ?? action.id}</code>
              <EffectBadge effect={action.effect} />
            </span>
            <span className="text-sm">{action.title}</span>
            <span className="text-muted-foreground text-xs">
              {connectorName} · <code>{action.id}</code>
            </span>
          </>
        ) : loading ? (
          <span className="text-muted-foreground text-sm">Loading…</span>
        ) : (
          <span className="text-destructive text-sm">
            <code>{actionId}</code> isn't offered by any app now.
          </span>
        )}
      </div>
      <Button type="button" size="sm" variant="outline" onClick={onChange}>
        Change
      </Button>
    </div>
  );
}

function MappingField({
  mapping,
  onChange,
  action,
  onSuggest,
  suggesting,
}: {
  mapping: string;
  onChange: (m: string) => void;
  action: Action | undefined;
  onSuggest: () => void;
  suggesting: boolean;
}) {
  const props = action ? schemaProperties(action.input) : [];
  return (
    <div className="grid gap-1">
      <div className="flex items-end justify-between gap-2">
        <Label htmlFor="destination-mapping">Mapping</Label>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={!action || suggesting}
          onClick={onSuggest}
        >
          <Sparkles /> Suggest
        </Button>
      </div>
      <Textarea
        id="destination-mapping"
        className="h-56 font-mono text-xs"
        spellCheck={false}
        placeholder={'{\n  "url": url,\n  "title": record.title\n}'}
        value={mapping}
        onChange={(e) => onChange(e.target.value)}
      />
      <p className="text-muted-foreground text-xs">
        A JSONata expression that builds the action's input from <code>url</code> (the URL sent, or
        the record's first URL field), <code>record</code> (<code>title</code>, <code>data</code> by
        field key, <code>type</code>, <code>relations</code>; null for a bare URL) and{" "}
        <code>workspace</code>. Suggest writes a skeleton from the action's input schema.
      </p>
      {props.length > 0 && (
        <Collapsible>
          <CollapsibleTrigger className="group text-muted-foreground flex items-center gap-1 text-xs">
            <ChevronRight className="size-3.5 transition-transform group-data-[panel-open]:rotate-90" />
            Expected input ({props.length} properties)
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-1">
            <PropertyList properties={props} />
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}

type PreviewResult =
  | { ok: true; result: Awaited<ReturnType<typeof client.destinations.preview>> }
  | { ok: false; error: string };

/**
 * Dry run of the mapping (debounced) against a picked record or a typed URL: the context the
 * mapping sees, the input it produces, and its issues. Calls nothing external.
 */
export function MappingPreview({
  actionId,
  mapping,
  typeId,
}: {
  actionId: string;
  mapping: string;
  typeId?: string;
}) {
  const [mode, setMode] = useState<"url" | "record">("url");
  const [url, setUrl] = useState("https://example.com/");
  const [record, setRecord] = useState<{ id: string; title: string | null } | null>(null);

  const urlOk = isHttpUrl(url.trim());
  const target =
    mode === "url" ? (urlOk ? { url: url.trim() } : null) : record ? { recordId: record.id } : null;
  // Debounce a string: a fresh object each render would never settle.
  const key = useDebounced(JSON.stringify({ actionId, mapping, ...target }), 400);
  const input = JSON.parse(key) as {
    actionId: string;
    mapping: string;
    url?: string;
    recordId?: string;
  };
  const ready = !!input.actionId && !!input.mapping.trim() && !!target;

  const preview = useQuery({
    queryKey: ["destinations", "preview", key],
    queryFn: (): Promise<PreviewResult> =>
      client.destinations.preview(input).then(
        (result) => ({ ok: true, result }),
        (e: unknown) => ({ ok: false, error: errorMessage(e) }),
      ),
    enabled: ready,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  const data = ready ? preview.data : undefined;

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Preview
          {preview.isFetching && <span className="text-muted-foreground text-xs">updating…</span>}
        </CardTitle>
        <CardDescription>A dry run of the mapping. Nothing is sent.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex gap-1" role="radiogroup">
          {(["url", "record"] as const).map((m) => (
            <Button
              key={m}
              type="button"
              size="sm"
              variant={mode === m ? "secondary" : "ghost"}
              role="radio"
              aria-checked={mode === m}
              onClick={() => setMode(m)}
            >
              {m === "url" ? "A URL" : "A record"}
            </Button>
          ))}
        </div>
        {mode === "url" ? (
          <div className="grid gap-1">
            <Input
              aria-label="URL to preview with"
              value={url}
              aria-invalid={(url.trim() !== "" && !urlOk) || undefined}
              onChange={(e) => setUrl(e.target.value)}
            />
            {!urlOk && <p className="text-destructive text-xs">Enter a full http(s) URL.</p>}
          </div>
        ) : (
          <RecordPicker typeId={typeId} value={record} onChange={setRecord} />
        )}

        {!actionId || !mapping.trim() ? (
          <p className="text-muted-foreground text-sm">Pick an action and write a mapping.</p>
        ) : !target ? (
          <p className="text-muted-foreground text-sm">
            {mode === "url" ? "Enter a URL." : "Pick a record."}
          </p>
        ) : !data ? (
          <p className="text-muted-foreground text-sm">Evaluating…</p>
        ) : !data.ok ? (
          <Alert variant="destructive">
            <AlertDescription>{data.error}</AlertDescription>
          </Alert>
        ) : (
          <PreviewOutput result={data.result} />
        )}
      </CardContent>
    </Card>
  );
}

function PreviewOutput({
  result,
}: {
  result: Awaited<ReturnType<typeof client.destinations.preview>>;
}) {
  return (
    <div className="grid gap-3">
      {result.ok ? (
        <p className="text-sm text-emerald-600">The input matches the action's schema.</p>
      ) : (
        <div className="grid gap-1">
          <span className="text-destructive text-sm font-medium">
            {result.issues.length} issue{result.issues.length === 1 ? "" : "s"}
          </span>
          <ul className="grid gap-0.5 text-xs">
            {result.issues.map((i, n) => (
              <li key={n} className="flex gap-2">
                <code className="text-muted-foreground shrink-0">{i.path || "(input)"}</code>
                <span className="text-destructive">{i.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="grid gap-1">
        <span className="text-xs font-medium">Action input</span>
        <JsonBlock
          value={result.input}
          empty="No input (the mapping failed or returned nothing)."
        />
      </div>
      <Collapsible defaultOpen>
        <CollapsibleTrigger className="group flex items-center gap-1 text-xs font-medium">
          <ChevronRight className="size-3.5 transition-transform group-data-[panel-open]:rotate-90" />
          Mapping context
        </CollapsibleTrigger>
        <CollapsibleContent className="pt-1">
          <JsonBlock value={result.context} className="max-h-72" />
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

/** Search records by title (within `typeId` when set) and pick one. */
export function RecordPicker({
  typeId,
  value,
  onChange,
}: {
  typeId?: string;
  value: { id: string; title: string | null } | null;
  onChange: (r: { id: string; title: string | null } | null) => void;
}) {
  const [q, setQ] = useState("");
  const search = useDebounced(q.trim(), 250);
  const records = useQuery({
    ...orpc.records.list.queryOptions({
      input: {
        search: search || undefined,
        typeId: typeId || undefined,
        sort: "_updatedAt",
        dir: "desc",
        limit: 8,
        offset: 0,
      },
    }),
    enabled: !value,
    placeholderData: keepPreviousData,
  });

  if (value) {
    return (
      <div className="flex items-center gap-2 border px-2 py-1 text-sm">
        <span className="truncate">{value.title ?? "Untitled"}</span>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="ml-auto"
          aria-label="Pick another record"
          onClick={() => onChange(null)}
        >
          <X />
        </Button>
      </div>
    );
  }
  return (
    <div className="grid gap-1">
      <Input
        aria-label="Search records"
        placeholder={typeId ? "Search records of this type…" : "Search records…"}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <ul className="divide-border grid max-h-48 divide-y overflow-y-auto border">
        {records.data?.items.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              className={cn("hover:bg-muted/50 w-full px-2 py-1 text-left text-sm")}
              onClick={() => onChange({ id: r.id, title: r.title })}
            >
              {r.title ?? "Untitled"}
            </button>
          </li>
        ))}
        {records.data?.items.length === 0 && (
          <li className="text-muted-foreground px-2 py-1 text-sm">No records found.</li>
        )}
      </ul>
    </div>
  );
}
