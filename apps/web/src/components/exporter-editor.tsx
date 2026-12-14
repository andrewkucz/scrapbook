import type { Exporter, exportTemplateSchema } from "@scrapbook/contract";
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
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Download, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { z } from "zod";

import { errorMessage } from "@/lib/errors";
import { csvTable, moveColumn, parseColumns, parseJsonContent } from "@/lib/transfer";
import { useDebounced } from "@/lib/use-debounced";
import { client, orpc } from "@/utils/orpc";

import { JsonBlock } from "./json-block";

type Template = z.infer<typeof exportTemplateSchema>;
type ExportFile = Awaited<ReturnType<typeof client.exporters.run>>;
type Format = Exporter["format"];

/** Saves a rendered export as a file in the browser. */
export function saveFile(file: Pick<ExportFile, "content" | "contentType" | "filename">) {
  const url = URL.createObjectURL(new Blob([file.content], { type: file.contentType }));
  const a = document.createElement("a");
  a.href = url;
  a.download = file.filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Runs a saved exporter and downloads the file. */
export function useDownloadExport() {
  return useMutation({
    mutationFn: (id: string) => client.exporters.run({ id }),
    onSuccess: (file) => {
      saveFile(file);
      toast.success(
        `Exported ${file.count} record${file.count === 1 ? "" : "s"}${
          file.errors.length ? `; ${file.errors.length} left out (mapping failed)` : ""
        }`,
      );
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

/**
 * Create (from a template or blank) or edit an exporter: a type, a format, a JSONata mapping
 * from `{record, workspace}` to one row, an optional filter and column order, with a live
 * preview of the first records.
 */
export function ExporterEditor({
  exporter,
  template,
  initialTypeId,
}: {
  exporter?: Exporter;
  template?: Template;
  initialTypeId?: string;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const types = useQuery(orpc.types.list.queryOptions());
  const start = exporter ?? template;

  const [name, setName] = useState(exporter?.name ?? template?.name ?? "");
  const [typeId, setTypeId] = useState(exporter?.typeId ?? initialTypeId ?? "");
  const [format, setFormat] = useState<Format>(start?.format ?? "csv");
  const [mapping, setMapping] = useState(start?.mapping ?? '{\n  "Title": record.title\n}');
  const [filter, setFilter] = useState(start?.filter ?? "");
  const [columns, setColumns] = useState<string[]>(start?.columns ?? []);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const input = {
        name: name.trim(),
        typeId,
        format,
        mapping,
        filter: filter.trim() || null,
        columns: columns.length ? columns : null,
      };
      return exporter
        ? client.exporters.update({ id: exporter.id, ...input })
        : client.exporters.create(input);
    },
    onMutate: () => setError(null),
    onSuccess: async (saved) => {
      queryClient.setQueryData(orpc.exporters.get.queryKey({ input: { id: saved.id } }), saved);
      await queryClient.invalidateQueries({ queryKey: orpc.exporters.key() });
      toast.success(exporter ? "Exporter saved" : `Created ${saved.name}`);
      if (!exporter) {
        await navigate({ to: "/exporters/$exporterId", params: { exporterId: saved.id } });
      }
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const canSave = !!name.trim() && !!typeId && !!mapping.trim() && !save.isPending;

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
        {template && (
          <p className="text-muted-foreground border-l-2 pl-3 text-sm">{template.description}</p>
        )}
        <div className="grid gap-1">
          <Label htmlFor="exporter-name">Name</Label>
          <Input
            id="exporter-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Back-sync CSV"
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid content-start gap-1">
            <Label htmlFor="exporter-type">Type</Label>
            <NativeSelect
              id="exporter-type"
              className="w-full"
              value={typeId}
              onChange={(e) => setTypeId(e.target.value)}
            >
              <NativeSelectOption value="">Pick a type…</NativeSelectOption>
              {types.data?.map((t) => (
                <NativeSelectOption key={t.id} value={t.id}>
                  {t.icon ? `${t.icon} ` : ""}
                  {t.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <div className="grid content-start gap-1">
            <Label htmlFor="exporter-format">Format</Label>
            <NativeSelect
              id="exporter-format"
              className="w-full"
              value={format}
              onChange={(e) => setFormat(e.target.value as Format)}
            >
              <NativeSelectOption value="csv">CSV</NativeSelectOption>
              <NativeSelectOption value="json">JSON</NativeSelectOption>
            </NativeSelect>
          </div>
        </div>
        <div className="grid gap-1">
          <Label htmlFor="exporter-mapping">Mapping</Label>
          <Textarea
            id="exporter-mapping"
            className="h-56 font-mono text-xs"
            spellCheck={false}
            value={mapping}
            onChange={(e) => setMapping(e.target.value)}
          />
          <p className="text-muted-foreground text-xs">
            JSONata over <code>record</code> (<code>title</code>, <code>data</code> by field key,{" "}
            <code>id</code>, <code>createdAt</code>, <code>relations</code>) and{" "}
            <code>workspace</code>, returning one row. Records whose mapping fails are left out and
            reported. Templates name the field keys they assume; adjust them to your type.
          </p>
        </div>
        <div className="grid gap-1">
          <Label htmlFor="exporter-filter">Filter (optional)</Label>
          <Input
            id="exporter-filter"
            className="font-mono text-xs"
            spellCheck={false}
            placeholder='record.data.status = "done"'
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <p className="text-muted-foreground text-xs">
            A JSONata condition; records where it isn't true are left out.
          </p>
        </div>
        {format === "csv" && <ColumnsField columns={columns} onChange={setColumns} />}
        <div className="flex justify-end gap-2">
          {exporter && (
            <Link to="/exporters" className="text-muted-foreground self-center text-sm">
              Cancel
            </Link>
          )}
          <Button type="submit" disabled={!canSave}>
            {exporter ? "Save" : "Create exporter"}
          </Button>
        </div>
      </div>
      <div className="lg:sticky lg:top-4 lg:self-start">
        <ExportPreview
          typeId={typeId}
          format={format}
          mapping={mapping}
          filter={filter}
          columns={columns}
          onUseColumns={setColumns}
        />
      </div>
    </form>
  );
}

/** CSV column order as chips: add, remove, move left/right. Empty = order of first appearance. */
function ColumnsField({
  columns,
  onChange,
}: {
  columns: string[];
  onChange: (c: string[]) => void;
}) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const next = parseColumns([...columns, draft].join("\n"));
    onChange(next);
    setDraft("");
  };
  return (
    <div className="grid gap-1">
      <Label htmlFor="exporter-column">Columns (optional)</Label>
      {columns.length > 0 && (
        <ol className="flex flex-wrap gap-1">
          {columns.map((c, i) => (
            <li key={c} className="bg-muted flex items-center gap-0.5 py-0.5 pr-0.5 pl-2 text-xs">
              <span className="text-muted-foreground mr-1 tabular-nums">{i + 1}</span>
              <span className="font-mono">{c}</span>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={`Move ${c} left`}
                disabled={i === 0}
                onClick={() => onChange(moveColumn(columns, i, -1))}
              >
                <ChevronLeft />
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={`Move ${c} right`}
                disabled={i === columns.length - 1}
                onClick={() => onChange(moveColumn(columns, i, 1))}
              >
                <ChevronRight />
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={`Remove ${c}`}
                onClick={() => onChange(columns.filter((x) => x !== c))}
              >
                <X />
              </Button>
            </li>
          ))}
        </ol>
      )}
      <div className="flex gap-2">
        <Input
          id="exporter-column"
          placeholder="Column name (or several, comma separated)"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (draft.trim()) add();
            }
          }}
        />
        <Button type="button" variant="outline" disabled={!draft.trim()} onClick={add}>
          Add
        </Button>
        {columns.length > 0 && (
          <Button type="button" variant="ghost" onClick={() => onChange([])}>
            Clear
          </Button>
        )}
      </div>
      <p className="text-muted-foreground text-xs">
        The CSV's column order; columns the mapping doesn't fill are left empty. Without any, the
        mapping's keys are used in order of first appearance.
      </p>
    </div>
  );
}

type PreviewResult = { ok: true; file: ExportFile } | { ok: false; error: string };

function ExportPreview({
  typeId,
  format,
  mapping,
  filter,
  columns,
  onUseColumns,
}: {
  typeId: string;
  format: Format;
  mapping: string;
  filter: string;
  columns: string[];
  onUseColumns: (c: string[]) => void;
}) {
  const key = useDebounced(JSON.stringify({ typeId, format, mapping, filter, columns }), 400);
  const debounced = JSON.parse(key) as { typeId: string; mapping: string };
  // Ready only once the debounced input (what's sent) is complete, not just the live props.
  const ready = !!typeId && !!mapping.trim() && !!debounced.typeId && !!debounced.mapping.trim();
  const preview = useQuery({
    queryKey: ["exporters", "preview", key],
    queryFn: (): Promise<PreviewResult> => {
      const input = JSON.parse(key) as {
        typeId: string;
        format: Format;
        mapping: string;
        filter: string;
        columns: string[];
      };
      return client.exporters
        .preview({
          typeId: input.typeId,
          format: input.format,
          mapping: input.mapping,
          filter: input.filter.trim() || null,
          columns: input.columns.length ? input.columns : null,
          limit: 10,
        })
        .then(
          (file) => ({ ok: true as const, file }),
          (e: unknown) => ({ ok: false as const, error: errorMessage(e) }),
        );
    },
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
        <CardDescription>The first 10 records, rendered. Nothing is saved.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {!typeId ? (
          <p className="text-muted-foreground text-sm">Pick a type.</p>
        ) : !mapping.trim() ? (
          <p className="text-muted-foreground text-sm">Write a mapping.</p>
        ) : !data ? (
          <p className="text-muted-foreground text-sm">Rendering…</p>
        ) : !data.ok ? (
          <Alert variant="destructive">
            <AlertDescription>{data.error}</AlertDescription>
          </Alert>
        ) : (
          <PreviewFile
            file={data.file}
            format={format}
            onUseColumns={columns.length ? undefined : onUseColumns}
          />
        )}
      </CardContent>
    </Card>
  );
}

function PreviewFile({
  file,
  format,
  onUseColumns,
}: {
  file: ExportFile;
  format: Format;
  onUseColumns?: (c: string[]) => void;
}) {
  const table = format === "csv" ? csvTable(file.content) : null;
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge variant="secondary">
          {file.count} record{file.count === 1 ? "" : "s"}
        </Badge>
        <code className="text-muted-foreground">{file.filename}</code>
        {table && onUseColumns && table.headers.length > 0 && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="ml-auto"
            onClick={() => onUseColumns(table.headers)}
          >
            Fix this column order
          </Button>
        )}
      </div>
      {file.errors.length > 0 && (
        <Alert variant="destructive">
          <AlertTitle>
            {file.errors.length} record{file.errors.length === 1 ? "" : "s"} left out
          </AlertTitle>
          <AlertDescription>
            <ul className="grid gap-0.5">
              {file.errors.map((e) => (
                <li key={e.recordId}>
                  <Link
                    to="/records/$recordId"
                    params={{ recordId: e.recordId }}
                    className="underline"
                  >
                    Record
                  </Link>
                  : {e.message}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {table ? (
        table.headers.length === 0 ? (
          <p className="text-muted-foreground text-sm">No rows.</p>
        ) : (
          <div className="max-h-[28rem] overflow-auto border">
            <Table>
              <TableHeader>
                <TableRow>
                  {table.headers.map((h, i) => (
                    <TableHead key={i} className="whitespace-nowrap">
                      {h}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {table.rows.map((row, r) => (
                  <TableRow key={r}>
                    {table.headers.map((_, c) => (
                      <TableCell key={c} className="max-w-56 truncate" title={row[c]}>
                        {row[c]}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )
      ) : (
        <JsonBlock value={parseJsonContent(file.content)} className="max-h-[28rem]" />
      )}
    </div>
  );
}

/** "Download" for a saved exporter. */
export function DownloadExportButton({
  exporterId,
  variant = "default",
}: {
  exporterId: string;
  variant?: "default" | "outline";
}) {
  const download = useDownloadExport();
  return (
    <Button
      type="button"
      variant={variant}
      size={variant === "outline" ? "sm" : "default"}
      disabled={download.isPending}
      onClick={() => download.mutate(exporterId)}
    >
      <Download /> {download.isPending ? "Exporting…" : "Download"}
    </Button>
  );
}
