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
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { formatValue } from "@/lib/enrichers";
import { errorMessage } from "@/lib/errors";
import { PREVIEW_ACTIONS, countActions, importActionTone, matchableFields } from "@/lib/transfer";
import { useDebounced } from "@/lib/use-debounced";
import { client, orpc } from "@/utils/orpc";

import { FileDrop, type PickedFile } from "./file-drop";

type Inspection = Awaited<ReturnType<typeof client.importers.inspect>>;

/**
 * Create an importer from a sample file (no `importer`): pick a type and a CSV, adjust the
 * suggested mapping and match field, check the preview, save, and optionally run it on that
 * file. With `importer`, edits its config; a file is only needed for the preview.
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
  const [file, setFile] = useState<PickedFile | null>(null);
  const [mapping, setMapping] = useState(importer?.mapping ?? "");
  const [matchField, setMatchField] = useState(importer?.matchField ?? "");
  const [runNow, setRunNow] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [inspection, setInspection] = useState<Inspection | null>(null);

  const type = types.data?.find((t) => t.id === typeId);

  const inspect = useMutation({
    mutationFn: (input: { typeId: string; file: string }) => client.importers.inspect(input),
    onMutate: () => setInspection(null),
    onSuccess: (r) => {
      setInspection(r);
      // A new importer takes the suggestions; an existing one keeps its config.
      if (!importer) {
        setMapping(r.suggestedMapping);
        setMatchField(r.suggestedMatchField ?? "");
      }
    },
  });

  // Read the file's columns whenever the file or the type changes.
  const fileText = file?.text;
  const inspectFile = inspect.mutate;
  useEffect(() => {
    if (typeId && fileText) inspectFile({ typeId, file: fileText });
  }, [typeId, fileText, inspectFile]);

  const save = useMutation({
    mutationFn: async () => {
      const input = {
        name: name.trim(),
        typeId,
        mapping,
        matchField: matchField || null,
      };
      const saved = importer
        ? await client.importers.update({ id: importer.id, ...input })
        : await client.importers.create(input);
      const run =
        !importer && runNow && file
          ? await client.importers.run({ id: saved.id, file: file.text, filename: file.name })
          : null;
      return { saved, run };
    },
    onMutate: () => setError(null),
    onSuccess: async ({ saved, run }) => {
      queryClient.setQueryData(orpc.importers.get.queryKey({ input: { id: saved.id } }), saved);
      await queryClient.invalidateQueries({ queryKey: orpc.importers.key() });
      toast.success(
        importer
          ? "Importer saved"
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

  const canSave = !!name.trim() && !!typeId && !!mapping.trim() && !save.isPending;
  const showConfig = !!importer || !!inspection;

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSave) save.mutate();
      }}
    >
      {error && (
        <Alert variant="destructive">
          <AlertTitle>Not saved</AlertTitle>
          <AlertDescription className="whitespace-pre-line">{error}</AlertDescription>
        </Alert>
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
        <div className="grid content-start gap-1">
          <Label>{importer ? "Sample file (for the preview)" : "File"}</Label>
          <FileDrop file={file} onFile={setFile} />
        </div>
      </div>

      {inspect.isPending && <p className="text-muted-foreground text-sm">Reading the file…</p>}
      {inspect.error && (
        <Alert variant="destructive">
          <AlertTitle>Couldn't read the file</AlertTitle>
          <AlertDescription>{errorMessage(inspect.error)}</AlertDescription>
        </Alert>
      )}
      {inspection && <FileSummary inspection={inspection} />}

      {showConfig && (
        <>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
            <div className="grid content-start gap-1">
              <Label htmlFor="importer-mapping">Mapping</Label>
              <Textarea
                id="importer-mapping"
                className="h-56 font-mono text-xs"
                spellCheck={false}
                placeholder={'{\n  "title": row.Title,\n  "rating": row.`My Rating`\n}'}
                value={mapping}
                onChange={(e) => setMapping(e.target.value)}
              />
              <p className="text-muted-foreground text-xs">
                JSONata over <code>row</code> (column header → cell text), <code>index</code>{" "}
                (0-based) and <code>file</code>, returning values by field key. Backticks quote
                headers with spaces. Text is converted to each field's kind: numbers, dates, choices
                by label, comma lists for multi-selects. Empty cells are left out.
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
                what changed), so importing the same export again doesn't duplicate. An id or URL
                column works best.
              </p>
            </div>
          </div>

          <ImportPreview typeId={typeId} mapping={mapping} matchField={matchField} file={file} />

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
            {!importer && file && (
              <Label className="flex items-center gap-2 pb-2 text-sm font-normal">
                <Switch checked={runNow} onCheckedChange={setRunNow} />
                Import {file.name} right away
              </Label>
            )}
            <Button type="submit" disabled={!canSave}>
              {importer ? "Save" : runNow && file ? "Create and import" : "Create importer"}
            </Button>
          </div>
        </>
      )}
    </form>
  );
}

function FileSummary({ inspection }: { inspection: Inspection }) {
  const { headers, rows, sample } = inspection;
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>
          {rows} row{rows === 1 ? "" : "s"}, {headers.length} column
          {headers.length === 1 ? "" : "s"}
        </CardTitle>
        <CardDescription>The first rows of the file, as read.</CardDescription>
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
                    <TableCell key={h} className="max-w-56 truncate" title={row[h]}>
                      {row[h]}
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
  file,
}: {
  typeId: string;
  mapping: string;
  matchField: string;
  file: PickedFile | null;
}) {
  // Key by the file's name and size rather than its text so the key stays small.
  const key = useDebounced(
    JSON.stringify({ typeId, mapping, matchField, file: file && `${file.name}:${file.size}` }),
    400,
  );
  const debounced = JSON.parse(key) as { typeId: string; mapping: string; file: string | null };
  // Ready only once the debounced input (what's sent) is complete, not just the live props.
  const ready =
    !!typeId &&
    !!mapping.trim() &&
    !!file &&
    !!debounced.typeId &&
    !!debounced.mapping.trim() &&
    !!debounced.file;
  const preview = useQuery({
    queryKey: ["importers", "preview", key],
    queryFn: (): Promise<PreviewResult> => {
      const input = JSON.parse(key) as { typeId: string; mapping: string; matchField: string };
      return client.importers
        .preview({
          typeId: input.typeId,
          mapping: input.mapping,
          matchField: input.matchField || null,
          file: file!.text,
          limit: 20,
        })
        .then(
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
        {!file ? (
          <p className="text-muted-foreground text-sm">Choose a file to preview.</p>
        ) : !mapping.trim() ? (
          <p className="text-muted-foreground text-sm">Write a mapping.</p>
        ) : !data ? (
          <p className="text-muted-foreground text-sm">Evaluating…</p>
        ) : !data.ok ? (
          <Alert variant="destructive">
            <AlertDescription>{data.error}</AlertDescription>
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
