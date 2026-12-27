import type { Enricher, EnricherAuto, enrichPresetSchema } from "@scrapbook/contract";
import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";
import { Switch } from "@scrapbook/ui/components/switch";
import { Textarea } from "@scrapbook/ui/components/textarea";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { KeyRound } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { z } from "zod";

import { AUTO_MODES } from "@/lib/auto-enrichment";
import {
  configTemplate,
  parseConfig,
  presetSchemes,
  providerProblem,
  stringifyConfig,
} from "@/lib/enrichers";
import { errorMessage } from "@/lib/errors";
import { fieldsOfKind } from "@/lib/transfer";
import { client, orpc } from "@/utils/orpc";

import { AccountDialog } from "./account-dialog";
import { RecordPicker } from "./destination-editor";
import { EnrichFlow } from "./enrich-flow";

export type Preset = z.infer<typeof enrichPresetSchema>;

const configString = (v: unknown) => (typeof v === "string" ? v : "");
type Kind = Enricher["kind"];

/**
 * Create (from a preset, or custom of a `kind`) or edit an enricher. The config is JSON
 * (search/lookup/linkTemplate for HTTP, definition/urlField for ScrapeLoom), checked as you
 * type; mappings and the query are JSONata.
 */
export function EnricherEditor({
  enricher,
  preset,
  kind: initialKind = "http",
  initialTypeId,
}: {
  enricher?: Enricher;
  preset?: Preset;
  kind?: Kind;
  initialTypeId?: string;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const types = useQuery(orpc.types.list.queryOptions());
  const presets = useQuery(orpc.enrichers.presets.queryOptions({ input: {} }));

  const start = enricher ?? preset;
  const [name, setName] = useState(enricher?.name ?? preset?.name ?? "");
  const [provider, setProvider] = useState(start?.provider ?? "");
  const [kind, setKind] = useState<Kind>(start?.kind ?? initialKind);
  const [typeId, setTypeId] = useState(enricher?.typeId ?? initialTypeId ?? "");
  const [refField, setRefField] = useState(enricher?.refField ?? "");
  const [query, setQuery] = useState(start?.query ?? (start ? "" : "record.title"));
  const [mapping, setMapping] = useState(start?.mapping ?? '{\n  "title": payload.title\n}');
  const [overwrite, setOverwrite] = useState(enricher?.overwrite ?? false);
  const [auto, setAuto] = useState<EnricherAuto>(enricher?.auto ?? "off");
  const [accountId, setAccountId] = useState(enricher?.accountId ?? "");
  const [configText, setConfigText] = useState(
    stringifyConfig(start?.config ?? configTemplate(initialKind)),
  );
  const [addingKey, setAddingKey] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const type = types.data?.find((t) => t.id === typeId);
  const refFields = fieldsOfKind(type?.fields, ["externalRef"]);
  const urlFields = fieldsOfKind(type?.fields, ["url"]);
  const config = parseConfig(kind, configText);
  const providerError = providerProblem(provider);
  // The preset this enricher came from (by provider), for its key help.
  const sourcePreset = preset ?? presets.data?.presets.find((p) => p.provider === provider);
  const credential = sourcePreset?.credential ?? null;

  const accounts = useQuery({
    ...orpc.accounts.list.queryOptions({ input: { provider } }),
    enabled: !!provider && !providerError,
  });

  /** Sets one key of the config JSON (from the ScrapeLoom helpers). */
  const setConfigKey = (key: string, value: string) => {
    const current = config.ok ? { ...config.value } : {};
    if (value) current[key] = value;
    else delete current[key];
    setConfigText(stringifyConfig(current));
  };

  const save = useMutation({
    mutationFn: () => {
      if (!config.ok) throw new Error(config.error);
      const input = {
        name: name.trim(),
        provider,
        kind,
        config: config.value,
        typeId,
        refField: refField || null,
        query: kind === "scrapeloom" ? null : query.trim() || null,
        mapping,
        accountId: accountId || null,
        overwrite,
        auto,
      };
      return enricher
        ? client.enrichers.update({ id: enricher.id, ...input })
        : client.enrichers.create(input);
    },
    onMutate: () => setError(null),
    onSuccess: async (saved) => {
      queryClient.setQueryData(orpc.enrichers.get.queryKey({ input: { id: saved.id } }), saved);
      await queryClient.invalidateQueries({ queryKey: orpc.enrichers.key() });
      toast.success(enricher ? "Lookup saved" : `Created ${saved.name}`);
      if (!enricher) {
        await navigate({ to: "/enrichers/$enricherId", params: { enricherId: saved.id } });
      }
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const canSave =
    !!name.trim() &&
    !!provider &&
    !providerError &&
    !!typeId &&
    !!mapping.trim() &&
    config.ok &&
    !save.isPending;

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        // The "Add key" dialog's form is portalled, but its submit still bubbles here.
        if (e.target !== e.currentTarget) return;
        if (canSave) save.mutate();
      }}
    >
      {error && (
        <Alert variant="destructive">
          <AlertTitle>Not saved</AlertTitle>
          <AlertDescription className="whitespace-pre-line">{error}</AlertDescription>
        </Alert>
      )}
      {preset && (
        <p className="text-muted-foreground border-l-2 pl-3 text-sm">{preset.description}</p>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid content-start gap-1">
          <Label htmlFor="enricher-name">Name</Label>
          <Input id="enricher-name" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="grid content-start gap-1">
          <Label htmlFor="enricher-type">Type</Label>
          <NativeSelect
            id="enricher-type"
            className="w-full"
            value={typeId}
            onChange={(e) => {
              setTypeId(e.target.value);
              setRefField("");
            }}
          >
            <NativeSelectOption value="">Pick a type…</NativeSelectOption>
            {types.data?.map((t) => (
              <NativeSelectOption key={t.id} value={t.id}>
                {t.icon ? `${t.icon} ` : ""}
                {t.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <p className="text-muted-foreground text-xs">Offered on records of this type.</p>
        </div>
        <div className="grid content-start gap-1">
          <Label htmlFor="enricher-provider">{kind === "site" ? "Website" : "Provider key"}</Label>
          {kind === "site" ? (
            <SitePicker
              value={provider}
              onChange={(p) => {
                setProvider(p);
                setAccountId("");
              }}
            />
          ) : (
            <Input
              id="enricher-provider"
              className="font-mono"
              value={provider}
              aria-invalid={!!providerError || undefined}
              onChange={(e) => {
                setProvider(e.target.value.trim());
                setAccountId("");
              }}
              placeholder="e.g. my_api"
            />
          )}
          <p
            className={providerError ? "text-destructive text-xs" : "text-muted-foreground text-xs"}
          >
            {providerError ??
              (kind === "site"
                ? "Its key names the external refs it stores; its active read capabilities run."
                : "Names the external refs it stores and the accounts it can use.")}
          </p>
        </div>
        <div className="grid content-start gap-1">
          <Label htmlFor="enricher-kind">Kind</Label>
          <NativeSelect
            id="enricher-kind"
            className="w-full"
            value={kind}
            onChange={(e) => {
              const k = e.target.value as Kind;
              setKind(k);
              setConfigText(stringifyConfig(configTemplate(k)));
            }}
          >
            <NativeSelectOption value="http">HTTP search / fetch by id</NativeSelectOption>
            <NativeSelectOption value="scrapeloom">
              ScrapeLoom on the record's URL
            </NativeSelectOption>
            <NativeSelectOption value="site">A website's capabilities</NativeSelectOption>
          </NativeSelect>
          <p className="text-muted-foreground text-xs">Changing it resets the config.</p>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid content-start gap-1">
          <Label htmlFor="enricher-ref">Store the pick in</Label>
          <NativeSelect
            id="enricher-ref"
            className="w-full"
            value={refField}
            disabled={!type}
            onChange={(e) => setRefField(e.target.value)}
          >
            <NativeSelectOption value="">Nowhere</NativeSelectOption>
            {refFields.map((f) => (
              <NativeSelectOption key={f.key} value={f.key}>
                {f.name} ({f.key})
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <p className="text-muted-foreground text-xs">
            An external ref field. With one, "Refresh" can look the record up again without a search
            {type && refFields.length === 0 ? "; this type has none yet" : ""}.
          </p>
        </div>
        <div className="grid content-start gap-1">
          <Label htmlFor="enricher-account">Account</Label>
          <div className="flex gap-2">
            <NativeSelect
              id="enricher-account"
              className="w-full"
              value={accountId}
              disabled={!provider || !!providerError}
              onChange={(e) => setAccountId(e.target.value)}
            >
              <NativeSelectOption value="">No account (no key)</NativeSelectOption>
              {accounts.data?.map((a) => (
                <NativeSelectOption key={a.id} value={a.id}>
                  {a.label} · {a.hint}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {kind !== "site" && (
              <Button
                type="button"
                variant="outline"
                disabled={!provider || !!providerError}
                onClick={() => setAddingKey(true)}
              >
                <KeyRound /> Add key
              </Button>
            )}
          </div>
          <p className="text-muted-foreground text-xs">
            {kind === "site"
              ? "A login of the website, linked from Scrape Weaver; the capability runs there as it."
              : (credential?.help ??
                (provider ? (
                  <>
                    Accounts for <code>{provider}</code>. Keys are stored encrypted, never in the
                    config.
                  </>
                ) : (
                  "Set a provider key first."
                )))}
          </p>
        </div>
      </div>

      {kind !== "scrapeloom" && (
        <div className="grid gap-1">
          <Label htmlFor="enricher-query">Query</Label>
          <Input
            id="enricher-query"
            className="font-mono text-xs"
            spellCheck={false}
            placeholder="record.title"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <p className="text-muted-foreground text-xs">
            JSONata over <code>record</code> giving the search text; editable before each search.
            Empty uses <code>record.title</code>.
          </p>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="grid content-start gap-1">
          <Label htmlFor="enricher-config">Config</Label>
          {kind === "scrapeloom" && (
            <div className="grid gap-2 pb-1 sm:grid-cols-2">
              <NativeSelect
                aria-label="ScrapeLoom definition"
                className="w-full"
                value={config.ok ? configString(config.value.definition) : ""}
                onChange={(e) => setConfigKey("definition", e.target.value)}
              >
                <NativeSelectOption value="">Definition…</NativeSelectOption>
                {presets.data?.definitions.map((d) => (
                  <NativeSelectOption key={d.name} value={d.name}>
                    {d.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <NativeSelect
                aria-label="URL field"
                className="w-full"
                value={config.ok ? configString(config.value.urlField) : ""}
                disabled={!type}
                onChange={(e) => setConfigKey("urlField", e.target.value)}
              >
                <NativeSelectOption value="">First URL field</NativeSelectOption>
                {urlFields.map((f) => (
                  <NativeSelectOption key={f.key} value={f.key}>
                    {f.name} ({f.key})
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
          )}
          <Textarea
            id="enricher-config"
            className="h-72 font-mono text-xs"
            spellCheck={false}
            value={configText}
            aria-invalid={!config.ok || undefined}
            onChange={(e) => setConfigText(e.target.value)}
          />
          {config.ok ? (
            <ConfigHelp kind={kind} provider={provider} definitions={presets.data?.definitions} />
          ) : (
            <p className="text-destructive text-xs">{config.error}</p>
          )}
        </div>
        <div className="grid content-start gap-1">
          <Label htmlFor="enricher-mapping">Mapping</Label>
          <Textarea
            id="enricher-mapping"
            className="h-72 font-mono text-xs"
            spellCheck={false}
            value={mapping}
            onChange={(e) => setMapping(e.target.value)}
          />
          <p className="text-muted-foreground text-xs">
            JSONata over <code>payload</code> (the looked-up result, or the ScrapeLoom output),{" "}
            <code>candidate</code> and <code>record</code>, returning values by field key. Text is
            converted to each field's kind (labels become choices); unknown keys and relations are
            ignored. Preset mappings name the keys they assume: adjust them to your type.
          </p>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Label className="flex items-start gap-2 self-start text-sm font-normal">
          <Switch checked={overwrite} onCheckedChange={setOverwrite} />
          <span className="grid gap-0.5">
            <span className="font-medium">Overwrite filled fields</span>
            <span className="text-muted-foreground text-xs">
              Off: the review only ticks fields that are empty. You can still tick others by hand.
            </span>
          </span>
        </Label>
        <div className="grid content-start gap-1">
          <Label htmlFor="enricher-auto">Run automatically</Label>
          <NativeSelect
            id="enricher-auto"
            className="w-full"
            value={auto}
            onChange={(e) => setAuto(e.target.value as EnricherAuto)}
          >
            {AUTO_MODES.map((m) => (
              <NativeSelectOption key={m.value} value={m.value}>
                {m.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <p className="text-muted-foreground text-xs">
            Runs only on captures and accepted agent proposals, never on records made by hand or
            imported. It fills empty fields only, unless "Overwrite filled fields" is on.
            {kind === "scrapeloom" && auto !== "off" && " ScrapeLoom always has exactly one match."}
          </p>
        </div>
      </div>

      <div className="flex justify-end gap-2">
        {enricher && (
          <Link to="/enrichers" className="text-muted-foreground self-center text-sm">
            Cancel
          </Link>
        )}
        <Button type="submit" disabled={!canSave}>
          {enricher ? "Save" : "Create lookup"}
        </Button>
      </div>

      {!providerError && provider && (
        <AccountDialog
          connector={{
            id: "",
            provider,
            name: sourcePreset?.name ?? provider,
            kind: "openapi",
            securitySchemes: presetSchemes(sourcePreset?.name ?? provider, credential),
            oauth: null,
          }}
          open={addingKey}
          onOpenChange={setAddingKey}
        />
      )}
    </form>
  );
}

function ConfigHelp({
  kind,
  provider,
  definitions,
}: {
  kind: Kind;
  provider: string;
  definitions: { name: string; description: string }[] | undefined;
}) {
  if (kind === "site") return <SiteConfigHelp provider={provider} />;
  if (kind === "scrapeloom") {
    return (
      <div className="text-muted-foreground grid gap-1 text-xs">
        <p>
          <code>definition</code>: a ScrapeLoom library definition that takes a <code>url</code>;{" "}
          <code>urlField</code>: the URL field to read (default: the first one with a value).
        </p>
        {definitions && definitions.length > 0 && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            {definitions.map((d) => (
              <div key={d.name} className="contents">
                <dt>
                  <code className="text-foreground">{d.name}</code>
                </dt>
                <dd>{d.description}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    );
  }
  return (
    <p className="text-muted-foreground text-xs">
      <code>search</code> {"{method, url, headers, body, results, candidate}"} turns the query into
      candidates <code>{"{id, title, subtitle, image, url}"}</code>; <code>lookup</code>{" "}
      {"{method, url, result}"} fetches the full payload for a picked id; <code>linkTemplate</code>{" "}
      builds the stored ref's link. URLs substitute <code>{"{query}"}</code> and{" "}
      <code>{"{id}"}</code>; <code>results</code>, <code>candidate</code>, <code>body</code> and{" "}
      <code>result</code> are JSONata.
    </p>
  );
}

/** Try the saved enricher on a record of its type; applying really writes. */
export function EnricherTestPanel({ enricher }: { enricher: Enricher }) {
  const [record, setRecord] = useState<{ id: string; title: string | null } | null>(null);
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Try it</CardTitle>
        <CardDescription>
          Uses the saved configuration (save changes first). Searching and previewing write nothing;
          Apply updates the record.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <RecordPicker typeId={enricher.typeId} value={record} onChange={setRecord} />
        {record && (
          <>
            <Link
              to="/records/$recordId"
              params={{ recordId: record.id }}
              className="text-muted-foreground text-xs underline"
            >
              Open the record
            </Link>
            <EnrichFlow
              key={`${record.id}-${enricher.updatedAt}`}
              enricher={enricher}
              recordId={record.id}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Picks a website (by its key) with active capabilities, for a `site` enricher. */
function SitePicker({ value, onChange }: { value: string; onChange: (provider: string) => void }) {
  const sites = useQuery(orpc.sites.list.queryOptions({ input: {} }));
  const usable =
    sites.data?.filter((s) => (s.live?.capabilities ?? 0) > 0 || s.provider === value) ?? [];
  return (
    <NativeSelect
      id="enricher-provider"
      className="w-full"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      <NativeSelectOption value="">Pick a website…</NativeSelectOption>
      {usable.map((s) => (
        <NativeSelectOption key={s.id} value={s.provider}>
          {s.name} ({s.provider})
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

/** The site config's shape, and the website's read capabilities to use in it. */
function SiteConfigHelp({ provider }: { provider: string }) {
  const sites = useQuery(orpc.sites.list.queryOptions({ input: {} }));
  const site = sites.data?.find((s) => s.provider === provider);
  const capabilities = useQuery({
    ...orpc.sites.capabilities.queryOptions({ input: { id: site?.id ?? "" } }),
    enabled: !!site,
  });
  const reads = (capabilities.data ?? []).filter((c) => c.effect === "read");
  return (
    <div className="text-muted-foreground grid gap-1 text-xs">
      <p>
        <code>search</code> {"{capability, input, results, candidate}"} runs a capability with{" "}
        <code>input</code> (JSONata over <code>query</code> and <code>record</code>), then{" "}
        <code>results</code> picks the list from its output and <code>candidate</code> turns each
        into <code>{"{id, title, subtitle, image, url}"}</code>. <code>lookup</code>{" "}
        {"{capability, input, result}"} fetches the full payload for a picked <code>id</code>;{" "}
        <code>linkTemplate</code> builds the stored ref's link.
      </p>
      {reads.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
          {reads.map((c) => (
            <div key={c.key} className="contents">
              <dt>
                <code className="text-foreground">{c.key}</code>
              </dt>
              <dd>{c.description ?? c.name}</dd>
            </div>
          ))}
        </dl>
      )}
      {site && capabilities.data && reads.length === 0 && (
        <p>{site.name} has no active read capability yet.</p>
      )}
    </div>
  );
}
