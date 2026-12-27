import type { ImportPreviewRow, Importer } from "@scrapbook/contract";
import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Badge } from "@scrapbook/ui/components/badge";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { Textarea } from "@scrapbook/ui/components/textarea";
import { cn } from "@scrapbook/ui/lib/utils";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Download, KeyRound, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { formatValue } from "@/lib/enrichers";
import { errorMessage } from "@/lib/errors";
import {
  type HeaderRow,
  IMPORT_FORMATS,
  type ImportFormat,
  PREVIEW_ACTIONS,
  countActions,
  headerRowsFrom,
  headersFromRows,
  importActionTone,
  importFilePicker,
  importFormatLabel,
  isRemoteFormat,
  matchableFields,
  providerFromUrl,
  sourceUrlProblem,
} from "@/lib/transfer";
import { useDebounced } from "@/lib/use-debounced";
import { client, orpc } from "@/utils/orpc";

import { AccountDialog } from "./account-dialog";
import { FileDrop, type PickedFile } from "./file-drop";

type Inspection = Awaited<ReturnType<typeof client.importers.inspect>>;
type InspectInput = Parameters<typeof client.importers.inspect>[0];

type SourceInput = NonNullable<Importer["source"]>;

/** A remote source as it was last fetched; inspect and the preview read this, not the inputs. */
type FetchedSource = {
  source: SourceInput;
  accountId: string | null;
  /** When it was fetched, so fetching again refreshes the preview. */
  at: number;
};

/** Where the preview reads rows from. */
type PreviewSource =
  | { format: "csv" | "json"; rows: string | null; file: PickedFile }
  | { format: "api" | "site"; rows: string | null; fetched: FetchedSource };

/**
 * Create an importer (no `importer`): pick a type and a source (a CSV or JSON file, or an API
 * URL), adjust the suggested mapping and match field, check the preview, save, and optionally
 * run it right away. With `importer`, edits its config; the format stays, and a file (or a
 * fetch, for an API) is only needed for the preview.
 */
export function ImporterEditor({
  importer,
  initialTypeId,
}: {
  importer?: Importer;
  initialTypeId?: string;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const types = useQuery(orpc.types.list.queryOptions());

  const [name, setName] = useState(importer?.name ?? "");
  const [typeId, setTypeId] = useState(importer?.typeId ?? initialTypeId ?? "");
  const [format, setFormat] = useState<ImportFormat>(importer?.format ?? "csv");
  const [file, setFile] = useState<PickedFile | null>(null);
  const [rows, setRows] = useState(importer?.rows ?? "");
  const [url, setUrl] = useState(importer?.source?.url ?? "");
  const [headerRows, setHeaderRows] = useState<HeaderRow[]>(() =>
    headerRowsFrom(importer?.source?.headers),
  );
  const [accountId, setAccountId] = useState(importer?.accountId ?? "");
  const [site, setSite] = useState(importer?.source?.site ?? "");
  const [capability, setCapability] = useState(importer?.source?.capability ?? "");
  const [capabilityInput, setCapabilityInput] = useState(
    importer?.source?.input ? JSON.stringify(importer.source.input, null, 2) : "{}",
  );
  const [fetched, setFetched] = useState<FetchedSource | null>(null);
  const [mapping, setMapping] = useState(importer?.mapping ?? "");
  const [matchField, setMatchField] = useState(importer?.matchField ?? "");
  const [runNow, setRunNow] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [inspection, setInspection] = useState<Inspection | null>(null);

  const type = types.data?.find((t) => t.id === typeId);
  const isApi = format === "api";
  const isSite = format === "site";
  const isRemote = isRemoteFormat(format);
  const rowsExpr = useDebounced(rows.trim(), 400);
  const siteInput = parseInputJson(capabilityInput);
  const urlProblem = isApi
    ? sourceUrlProblem(url)
    : isSite
      ? !site || !capability
        ? "Pick the website and its capability"
        : siteInput === null
          ? "The input isn't a JSON object"
          : null
      : null;

  // The suggestions last applied; a mapping still equal to them is replaced by new ones, so
  // re-reading (another type, a rows expression) doesn't throw away edits.
  const suggested = useRef({ mapping: "", matchField: "" });
  const inspect = useMutation({
    mutationFn: (input: InspectInput) => client.importers.inspect(input),
    onMutate: () => setInspection(null),
    onSuccess: (r) => {
      setInspection(r);
      // A new importer takes the suggestions; an existing one keeps its config.
      if (importer) return;
      const next = { mapping: r.suggestedMapping, matchField: r.suggestedMatchField ?? "" };
      setMapping((m) => (!m.trim() || m === suggested.current.mapping ? next.mapping : m));
      setMatchField((f) => (!f || f === suggested.current.matchField ? next.matchField : f));
      suggested.current = next;
    },
  });

  // Read the columns whenever the source, its rows expression or the type changes. An API is
  // only read when fetched (the button), never on every keystroke in the URL.
  const fileText = file?.text;
  const inspectSource = inspect.mutate;
  useEffect(() => {
    if (!typeId) return;
    const rowsInput = format === "csv" ? null : rowsExpr || null;
    if (format === "api" || format === "site") {
      if (!fetched) return;
      inspectSource({
        typeId,
        format,
        rows: rowsInput,
        source: fetched.source,
        accountId: fetched.accountId,
      });
    } else if (fileText) {
      inspectSource({ typeId, format, rows: rowsInput, file: fileText });
    }
  }, [typeId, format, fileText, rowsExpr, fetched, inspectSource]);

  const pickFormat = (f: ImportFormat) => {
    if (f === format) return;
    setFormat(f);
    setFile(null);
    setFetched(null);
    setInspection(null);
    inspect.reset();
  };

  const sourceInput = (): SourceInput =>
    isSite
      ? { site, capability, input: siteInput ?? {} }
      : { url: url.trim(), headers: headersFromRows(headerRows) };
  const fetchSource = () => {
    setFetched({ source: sourceInput(), accountId: accountId || null, at: Date.now() });
  };
  // The inputs moved on since the last fetch: say so, the sample is from the old one.
  const fetchedStale =
    !!fetched &&
    (JSON.stringify(fetched.source) !== JSON.stringify(sourceInput()) ||
      fetched.accountId !== (accountId || null));

  const save = useMutation({
    mutationFn: async () => {
      const input = {
        name: name.trim(),
        typeId,
        format,
        mapping,
        matchField: matchField || null,
        rows: format === "csv" ? null : rows.trim() || null,
        source: isRemote ? sourceInput() : null,
        accountId: isRemote ? accountId || null : null,
        schedule: importer?.schedule ?? "off",
      };
      const saved = importer
        ? await client.importers.update({ id: importer.id, ...input })
        : await client.importers.create(input);
      let run = null;
      if (!importer && runNow) {
        if (isRemote) run = await client.importers.run({ id: saved.id });
        else if (file) {
          run = await client.importers.run({ id: saved.id, file: file.text, filename: file.name });
        }
      }
      return { saved, run };
    },
    onMutate: () => setError(null),
    onSuccess: async ({ saved, run }) => {
      queryClient.setQueryData(orpc.importers.get.queryKey({ input: { id: saved.id } }), saved);
      await queryClient.invalidateQueries({ queryKey: orpc.importers.key() });
      toast.success(
        importer
          ? "Import saved"
          : run
            ? `Created ${saved.name}; importing…`
            : `Created ${saved.name}`,
      );
      if (!importer) {
        await navigate({ to: "/importers/$importerId", params: { importerId: saved.id } });
      }
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const canSave = !!name.trim() && !!typeId && !!mapping.trim() && !urlProblem && !save.isPending;
  const showConfig = !!importer || !!inspection;
  const canRunNow = isRemote || !!file;
  const previewSource: PreviewSource | null =
    format === "api" || format === "site"
      ? fetched && { format, rows: rowsExpr || null, fetched }
      : file && { format, rows: format === "csv" ? null : rowsExpr || null, file };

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

      {!importer && (
        <fieldset className="grid gap-1">
          <legend className="mb-1 text-sm font-medium">Source</legend>
          <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Source">
            {IMPORT_FORMATS.map((f) => (
              <button
                key={f.value}
                type="button"
                role="radio"
                aria-checked={f.value === format}
                onClick={() => pickFormat(f.value)}
                className={cn(
                  "grid gap-0.5 border p-2 text-left text-sm transition-colors",
                  f.value === format ? "border-foreground bg-muted" : "hover:bg-muted/50",
                )}
              >
                <span className="font-medium">{f.label}</span>
                <span className="text-muted-foreground text-xs">{f.description}</span>
              </button>
            ))}
          </div>
        </fieldset>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid content-start gap-1">
          <Label htmlFor="importer-type">Type</Label>
          <NativeSelect
            id="importer-type"
            className="w-full"
            value={typeId}
            onChange={(e) => {
              setTypeId(e.target.value);
              setMatchField("");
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
          <p className="text-muted-foreground text-xs">Each row becomes a record of this type.</p>
        </div>
        {(format === "csv" || format === "json") && (
          <div className="grid content-start gap-1">
            <Label>
              {importer
                ? `Sample ${importFormatLabel(format)} file (for the preview)`
                : `${importFormatLabel(format)} file`}
            </Label>
            <FileDrop file={file} onFile={setFile} {...importFilePicker(format)} />
          </div>
        )}
      </div>

      {isApi && (
        <ApiSourceFields
          url={url}
          onUrl={setUrl}
          urlProblem={url ? urlProblem : null}
          headerRows={headerRows}
          onHeaderRows={setHeaderRows}
          accountId={accountId}
          onAccountId={setAccountId}
        />
      )}

      {isSite && (
        <SiteSourceFields
          site={site}
          onSite={(s) => {
            setSite(s);
            setCapability("");
            setAccountId("");
          }}
          capability={capability}
          onCapability={setCapability}
          input={capabilityInput}
          onInput={setCapabilityInput}
          inputProblem={siteInput === null ? "The input isn't a JSON object" : null}
          accountId={accountId}
          onAccountId={setAccountId}
        />
      )}

      {format !== "csv" && (
        <div className="grid gap-1">
          <Label htmlFor="importer-rows">Rows</Label>
          <Input
            id="importer-rows"
            className="font-mono text-xs"
            spellCheck={false}
            placeholder="Auto-detect"
            value={rows}
            onChange={(e) => setRows(e.target.value)}
          />
          <p className="text-muted-foreground text-xs">
            JSONata picking the array of rows from the document, e.g. <code>results</code> or{" "}
            <code>data.items</code>. Empty: the document itself if it's an array, else its only
            array of objects.
          </p>
        </div>
      )}

      {isRemote && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            disabled={!typeId || !!urlProblem || inspect.isPending}
            onClick={fetchSource}
          >
            <Download />{" "}
            {isSite ? (fetched ? "Run again" : "Run") : fetched ? "Fetch again" : "Fetch"}
          </Button>
          <span className="text-muted-foreground text-xs">
            {!typeId
              ? "Pick a type first."
              : fetchedStale
                ? "Changed since the last fetch; fetch again to see the new response."
                : isSite && !fetched
                  ? "Runs the capability once and reads its output's rows."
                  : fetched
                    ? `Fetched ${new Date(fetched.at).toLocaleTimeString()}.`
                    : importer
                      ? "Fetch the source to preview the mapping against live data."
                      : "Reads the response's rows and suggests a mapping."}
          </span>
        </div>
      )}

      {inspect.isPending && (
        <p className="text-muted-foreground text-sm">
          {isRemote ? "Fetching the source…" : "Reading the file…"}
        </p>
      )}
      {inspect.error && (
        <Alert variant="destructive">
          <AlertTitle>
            {isRemote ? "Couldn't fetch the source" : "Couldn't read the file"}
          </AlertTitle>
          <AlertDescription className="whitespace-pre-line">
            {errorMessage(inspect.error)}
          </AlertDescription>
        </Alert>
      )}
      {inspection && <SourceSummary inspection={inspection} api={isRemote} />}

      {showConfig && (
        <>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
            <div className="grid content-start gap-1">
              <Label htmlFor="importer-mapping">Mapping</Label>
              <Textarea
                id="importer-mapping"
                className="h-56 font-mono text-xs"
                spellCheck={false}
                placeholder={
                  format === "csv"
                    ? '{\n  "title": row.Title,\n  "rating": row.`My Rating`\n}'
                    : '{\n  "title": row.title,\n  "rating": row.rating\n}'
                }
                value={mapping}
                onChange={(e) => setMapping(e.target.value)}
              />
              <p className="text-muted-foreground text-xs">
                {format === "csv" ? (
                  <>
                    JSONata over <code>row</code> (column header → cell text), <code>index</code>{" "}
                    (0-based) and <code>file</code>, returning values by field key. Backticks quote
                    headers with spaces.
                  </>
                ) : (
                  <>
                    JSONata over <code>row</code> (one item, with its JSON values),{" "}
                    <code>index</code> (0-based) and <code>file</code>, returning values by field
                    key. Backticks quote keys with spaces.
                  </>
                )}{" "}
                Text is converted to each field's kind: numbers, dates, choices by label, comma
                lists for multi-selects. Empty values are left out.
              </p>
            </div>
            <div className="grid content-start gap-1">
              <Label htmlFor="importer-match">Match field</Label>
              <NativeSelect
                id="importer-match"
                className="w-full"
                value={matchField}
                disabled={!type}
                onChange={(e) => setMatchField(e.target.value)}
              >
                <NativeSelectOption value="">None (always add)</NativeSelectOption>
                {matchableFields(type?.fields).map((f) => (
                  <NativeSelectOption key={f.key} value={f.key}>
                    {f.name} ({f.kind})
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <p className="text-muted-foreground text-xs">
                With a match field, a row whose value matches an existing record updates it (only
                what changed), so importing the same {isRemote ? "response" : "export"} again
                doesn't duplicate. An id or URL works best.
              </p>
            </div>
          </div>

          <ImportPreview
            typeId={typeId}
            mapping={mapping}
            matchField={matchField}
            format={format}
            source={previewSource}
          />

          <div className="flex flex-wrap items-end gap-4">
            <div className="grid min-w-64 flex-1 gap-1">
              <Label htmlFor="importer-name">Name</Label>
              <Input
                id="importer-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={
                  type ? `e.g. ${type.name} from my old app` : "e.g. Export from my old app"
                }
              />
            </div>
            {!importer && canRunNow && (
              <Label className="flex items-center gap-2 pb-2 text-sm font-normal">
                <Switch checked={runNow} onCheckedChange={setRunNow} />
                {isApi
                  ? "Import from the URL right away"
                  : isSite
                    ? "Import from the website right away"
                    : `Import ${file?.name} right away`}
              </Label>
            )}
            <Button type="submit" disabled={!canSave}>
              {importer ? "Save" : runNow && canRunNow ? "Create and import" : "Create import"}
            </Button>
          </div>
        </>
      )}
    </form>
  );
}

function parseInputJson(text: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(text.trim() || "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * A website importer's source (ADR 0038): one of the linked site's active read capabilities in
 * Scrape Weaver, its input, and the login (account) it runs as.
 */
function SiteSourceFields({
  site,
  onSite,
  capability,
  onCapability,
  input,
  onInput,
  inputProblem,
  accountId,
  onAccountId,
}: {
  site: string;
  onSite: (provider: string) => void;
  capability: string;
  onCapability: (key: string) => void;
  input: string;
  onInput: (text: string) => void;
  inputProblem: string | null;
  accountId: string;
  onAccountId: (id: string) => void;
}) {
  const sites = useQuery(orpc.sites.list.queryOptions({ input: {} }));
  const picked = sites.data?.find((s) => s.provider === site);
  const capabilities = useQuery({
    ...orpc.sites.capabilities.queryOptions({ input: { id: picked?.id ?? "" } }),
    enabled: !!picked,
  });
  const accounts = useQuery(orpc.accounts.list.queryOptions({ input: {} }));
  const reads = (capabilities.data ?? []).filter((c) => c.effect === "read");
  const usable = sites.data?.filter((s) => (s.live?.capabilities ?? 0) > 0) ?? [];
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="grid content-start gap-1">
        <Label htmlFor="importer-site">Website</Label>
        <NativeSelect
          id="importer-site"
          className="w-full"
          value={site}
          onChange={(e) => onSite(e.target.value)}
        >
          <NativeSelectOption value="">Pick a website…</NativeSelectOption>
          {usable.map((s) => (
            <NativeSelectOption key={s.id} value={s.provider}>
              {s.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <p className="text-muted-foreground text-xs">
          {sites.data && usable.length === 0
            ? "No linked website has an active capability yet: add one in Scrape Weaver."
            : "Linked websites with an active capability."}
        </p>
      </div>
      <div className="grid content-start gap-1">
        <Label htmlFor="importer-capability">Capability</Label>
        <NativeSelect
          id="importer-capability"
          className="w-full"
          value={capability}
          disabled={!picked}
          onChange={(e) => onCapability(e.target.value)}
        >
          <NativeSelectOption value="">Pick a capability…</NativeSelectOption>
          {reads.map((c) => (
            <NativeSelectOption key={c.key} value={c.key}>
              {c.name} ({c.key})
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <p className="text-muted-foreground text-xs">Only read capabilities import.</p>
      </div>
      <div className="grid content-start gap-1">
        <Label htmlFor="importer-site-input">Input</Label>
        <Textarea
          id="importer-site-input"
          className="h-24 font-mono text-xs"
          spellCheck={false}
          value={input}
          aria-invalid={!!inputProblem || undefined}
          onChange={(e) => onInput(e.target.value)}
        />
        <p className={cn("text-xs", inputProblem ? "text-destructive" : "text-muted-foreground")}>
          {inputProblem ?? "The capability's input, as JSON, the same on every run."}
        </p>
      </div>
      <div className="grid content-start gap-1">
        <Label htmlFor="importer-site-account">Account</Label>
        <NativeSelect
          id="importer-site-account"
          className="w-full"
          value={accountId}
          disabled={!site}
          onChange={(e) => onAccountId(e.target.value)}
        >
          <NativeSelectOption value="">Not signed in</NativeSelectOption>
          {accounts.data
            ?.filter((a) => a.provider === site)
            .map((a) => (
              <NativeSelectOption key={a.id} value={a.id}>
                {a.label} · {a.hint}
              </NativeSelectOption>
            ))}
        </NativeSelect>
        <p className="text-muted-foreground text-xs">
          A login linked from Scrape Weaver; it runs there, and Weaver renews its session.
        </p>
      </div>
    </div>
  );
}

/**
 * An API importer's request: URL, extra headers, and an account whose key is applied like a
 * connector's (keys never live in the importer).
 */
function ApiSourceFields({
  url,
  onUrl,
  urlProblem,
  headerRows,
  onHeaderRows,
  accountId,
  onAccountId,
}: {
  url: string;
  onUrl: (url: string) => void;
  urlProblem: string | null;
  headerRows: HeaderRow[];
  onHeaderRows: (rows: HeaderRow[]) => void;
  accountId: string;
  onAccountId: (id: string) => void;
}) {
  const accounts = useQuery(orpc.accounts.list.queryOptions({ input: {} }));
  const [addingKey, setAddingKey] = useState(false);
  const provider = providerFromUrl(url);

  // Select the account just added through "Add key". The refreshed list can arrive after the
  // dialog closes, so the ids from before stay until a new one shows up (or the next "Add key").
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!known.current || addingKey || !accounts.data) return;
    const added = accounts.data.find((a) => !known.current!.has(a.id));
    if (!added) return;
    known.current = null;
    onAccountId(added.id);
  }, [accounts.data, addingKey, onAccountId]);

  const setHeader = (i: number, patch: Partial<HeaderRow>) =>
    onHeaderRows(headerRows.map((r, n) => (n === i ? { ...r, ...patch } : r)));

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="grid content-start gap-1 sm:col-span-2">
        <Label htmlFor="importer-url">URL</Label>
        <Input
          id="importer-url"
          type="url"
          className="font-mono text-xs"
          spellCheck={false}
          placeholder="https://api.example.com/v1/items"
          value={url}
          aria-invalid={!!urlProblem || undefined}
          onChange={(e) => onUrl(e.target.value)}
        />
        <p className={cn("text-xs", urlProblem ? "text-destructive" : "text-muted-foreground")}>
          {urlProblem ?? "Fetched with GET on each run; the response must be JSON."}
        </p>
      </div>

      <div className="grid content-start gap-1">
        <Label htmlFor="importer-account">Account</Label>
        <div className="flex gap-2">
          <NativeSelect
            id="importer-account"
            className="w-full"
            value={accountId}
            onChange={(e) => onAccountId(e.target.value)}
          >
            <NativeSelectOption value="">No account (no key)</NativeSelectOption>
            {accounts.data?.map((a) => (
              <NativeSelectOption key={a.id} value={a.id}>
                {a.label} · {a.provider} · {a.hint}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Button
            type="button"
            variant="outline"
            disabled={!provider}
            onClick={() => {
              known.current = new Set(accounts.data?.map((a) => a.id));
              setAddingKey(true);
            }}
          >
            <KeyRound /> Add key
          </Button>
        </div>
        <p className="text-muted-foreground text-xs">
          Its key is sent with the request (API key, bearer token or basic auth). Keys are stored
          encrypted, never in the import.
        </p>
      </div>

      <div className="grid content-start gap-1">
        <span className="text-sm font-medium">Headers</span>
        {headerRows.map((r, i) => (
          <div key={i} className="flex gap-2">
            <Input
              aria-label={`Header ${i + 1} name`}
              className="font-mono text-xs"
              spellCheck={false}
              placeholder="Accept"
              value={r.key}
              onChange={(e) => setHeader(i, { key: e.target.value })}
            />
            <Input
              aria-label={`Header ${i + 1} value`}
              className="font-mono text-xs"
              spellCheck={false}
              placeholder="application/json"
              value={r.value}
              onChange={(e) => setHeader(i, { value: e.target.value })}
            />
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={`Remove header ${i + 1}`}
              onClick={() => onHeaderRows(headerRows.filter((_, n) => n !== i))}
            >
              <X />
            </Button>
          </div>
        ))}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="justify-self-start"
          onClick={() => onHeaderRows([...headerRows, { key: "", value: "" }])}
        >
          <Plus /> Add header
        </Button>
        <p className="text-muted-foreground text-xs">
          Optional. Put keys in an account, not here: headers are stored as plain text.
        </p>
      </div>

      {provider && (
        <AccountDialog
          connector={{
            id: "",
            provider,
            name: provider,
            kind: "openapi",
            securitySchemes: [],
            oauth: null,
          }}
          open={addingKey}
          onOpenChange={setAddingKey}
        />
      )}
    </div>
  );
}

function SourceSummary({ inspection, api }: { inspection: Inspection; api: boolean }) {
  const { headers, rows, sample } = inspection;
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>
          {rows} row{rows === 1 ? "" : "s"}, {headers.length} column
          {headers.length === 1 ? "" : "s"}
        </CardTitle>
        <CardDescription>
          The first rows of the {api ? "response" : "file"}, as read.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="max-h-64 overflow-auto border">
          <Table>
            <TableHeader>
              <TableRow>
                {headers.map((h) => (
                  <TableHead key={h} className="whitespace-nowrap">
                    {h}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {sample.map((row, i) => (
                <TableRow key={i}>
                  {headers.map((h) => (
                    <TableCell key={h} className="max-w-56 truncate" title={cellText(row[h])}>
                      {cellText(row[h])}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

type PreviewResult =
  | { ok: true; rows: ImportPreviewRow[]; total: number }
  | { ok: false; error: string };

/** What the first rows would become (debounced). Nothing is written. */
function ImportPreview({
  typeId,
  mapping,
  matchField,
  format,
  source,
}: {
  typeId: string;
  mapping: string;
  matchField: string;
  format: ImportFormat;
  source: PreviewSource | null;
}) {
  // Key a file by its name and size rather than its text so the key stays small; an API by
  // the request and when it was fetched.
  const sourceKey =
    source &&
    ("fetched" in source
      ? { format: source.format, rows: source.rows, fetched: source.fetched }
      : {
          format: source.format,
          rows: source.rows,
          file: `${source.file.name}:${source.file.size}`,
        });
  const key = useDebounced(JSON.stringify({ typeId, mapping, matchField, source: sourceKey }), 400);
  const debounced = JSON.parse(key) as {
    typeId: string;
    mapping: string;
    matchField: string;
    source: typeof sourceKey;
  };
  // Ready only once the debounced input (what's sent) is complete, not just the live props.
  const ready =
    !!typeId &&
    !!mapping.trim() &&
    !!source &&
    !!debounced.typeId &&
    !!debounced.mapping.trim() &&
    !!debounced.source;
  const preview = useQuery({
    queryKey: ["importers", "preview", key],
    queryFn: (): Promise<PreviewResult> => {
      const input = debounced;
      const s = input.source!;
      const common = {
        typeId: input.typeId,
        mapping: input.mapping,
        matchField: input.matchField || null,
        format: s.format,
        rows: s.rows,
        limit: 20,
      };
      const request = s.fetched
        ? client.importers.preview({
            ...common,
            source: s.fetched.source,
            accountId: s.fetched.accountId,
          })
        : // The file is keyed by name and size; its text comes from the live props.
          client.importers.preview({
            ...common,
            file: source && "file" in source ? source.file.text : undefined,
          });
      return request.then(
        (r) => ({ ok: true as const, ...r }),
        (e: unknown) => ({ ok: false as const, error: errorMessage(e) }),
      );
    },
    enabled: ready,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  const data = ready ? preview.data : undefined;
  const counts = data?.ok ? countActions(data.rows) : null;

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Preview
          {preview.isFetching && <span className="text-muted-foreground text-xs">updating…</span>}
        </CardTitle>
        <CardDescription>
          {data?.ok
            ? `The first ${data.rows.length} of ${data.total} rows. Nothing is written.`
            : "What the first rows would become. Nothing is written."}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {!source ? (
          <p className="text-muted-foreground text-sm">
            {isRemoteFormat(format) ? "Fetch the source to preview." : "Choose a file to preview."}
          </p>
        ) : !mapping.trim() ? (
          <p className="text-muted-foreground text-sm">Write a mapping.</p>
        ) : !data ? (
          <p className="text-muted-foreground text-sm">Evaluating…</p>
        ) : !data.ok ? (
          <Alert variant="destructive">
            <AlertDescription className="whitespace-pre-line">{data.error}</AlertDescription>
          </Alert>
        ) : (
          <>
            {counts && (
              <div className="flex flex-wrap gap-2">
                {PREVIEW_ACTIONS.filter((a) => counts[a] > 0).map((a) => (
                  <Badge key={a} variant={importActionTone(a)}>
                    {counts[a]} {a}
                  </Badge>
                ))}
              </div>
            )}
            <PreviewTable rows={data.rows} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

function PreviewTable({ rows }: { rows: ImportPreviewRow[] }) {
  return (
    <div className="max-h-[28rem] overflow-auto border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-12 text-right">Row</TableHead>
            <TableHead className="w-24">Action</TableHead>
            <TableHead>Values</TableHead>
            <TableHead>Issues</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.row} className="align-top">
              <TableCell className="text-right tabular-nums">{r.row}</TableCell>
              <TableCell>
                <Badge variant={importActionTone(r.action)}>{r.action}</Badge>
              </TableCell>
              <TableCell className="max-w-md whitespace-normal">
                <dl className="grid grid-cols-[auto_1fr] gap-x-2 text-xs">
                  {Object.entries(r.data).map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="text-muted-foreground font-mono">{k}</dt>
                      <dd className="break-words">{formatValue(v)}</dd>
                    </div>
                  ))}
                </dl>
              </TableCell>
              <TableCell className="max-w-xs text-xs whitespace-normal">
                {r.error && <p className="text-destructive">{r.error}</p>}
                {r.issues.map((i, n) => (
                  <p key={n} className="text-amber-600 dark:text-amber-500">
                    {i.field ? <code>{i.field}</code> : null}
                    {i.field ? ": " : ""}
                    {i.message}
                  </p>
                ))}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** Sample cells: CSV cells are text; JSON values may be anything. */
function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}
