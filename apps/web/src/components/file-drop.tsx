import { Button } from "@scrapbook/ui/components/button";
import { cn } from "@scrapbook/ui/lib/utils";
import { FileText, Upload, X } from "lucide-react";
import { useId, useRef, useState } from "react";

import { formatBytes, importFileProblem } from "@/lib/transfer";

export type PickedFile = { name: string; size: number; text: string };

/**
 * Pick or drop a CSV (or, with `accept`, another text file); it's read as text in the browser (5 MB at most) and handed to `onFile`.
 * Shows the picked file with a way to clear it.
 */
export function FileDrop({
  file,
  onFile,
  accept = ".csv,text/csv,text/plain",
  label = "Drop a CSV here, or choose a file",
  hint = "CSV, up to 5 MB",
  disabled,
}: {
  file: PickedFile | null;
  onFile: (file: PickedFile | null) => void;
  accept?: string;
  label?: string;
  hint?: string;
  disabled?: boolean;
}) {
  const [readError, setReadError] = useState<string | null>(null);
  return (
    <RawFileDrop
      file={file}
      accept={accept}
      label={label}
      hint={hint}
      disabled={disabled}
      problem={importFileProblem}
      error={readError}
      onFile={async (f) => {
        setReadError(null);
        if (!f) return onFile(null);
        try {
          onFile({ name: f.name, size: f.size, text: await f.text() });
        } catch {
          setReadError(`Couldn't read ${f.name}.`);
        }
      }}
    />
  );
}

/**
 * Pick or drop a file and hand over the raw `File` (e.g. for an upload). `problem` checks it
 * first; a file it refuses is shown as an error and not handed over.
 */
export function RawFileDrop({
  file,
  onFile,
  problem,
  accept,
  label = "Drop a file here, or choose one",
  hint,
  error: outerError,
  disabled,
}: {
  file: { name: string; size: number } | null;
  onFile: (file: File | null) => void | Promise<void>;
  problem?: (file: File) => string | null;
  accept?: string;
  label?: string;
  hint?: string;
  error?: string | null;
  disabled?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pick = (f: File | undefined) => {
    if (!f) return;
    const p = problem?.(f) ?? null;
    setError(p);
    if (!p) void onFile(f);
  };

  if (file) {
    return (
      <div className="flex items-center gap-2 border px-3 py-2 text-sm">
        <FileText className="text-muted-foreground size-4 shrink-0" />
        <span className="min-w-0 truncate font-medium">{file.name}</span>
        <span className="text-muted-foreground shrink-0 text-xs">{formatBytes(file.size)}</span>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="ml-auto"
          aria-label="Choose another file"
          disabled={disabled}
          onClick={() => {
            void onFile(null);
            if (input.current) input.current.value = "";
          }}
        >
          <X />
        </Button>
      </div>
    );
  }

  const shown = error ?? outerError;
  return (
    <div className="grid gap-1">
      <label
        htmlFor={id}
        className={cn(
          "text-muted-foreground flex cursor-pointer flex-col items-center gap-2 border border-dashed px-4 py-8 text-center text-sm",
          over && "border-primary bg-muted/50",
          disabled && "pointer-events-none opacity-50",
        )}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          pick(e.dataTransfer.files[0]);
        }}
      >
        <Upload className="size-5" />
        {label}
        {hint && <span className="text-xs">{hint}</span>}
      </label>
      <input
        ref={input}
        id={id}
        type="file"
        accept={accept}
        className="sr-only"
        disabled={disabled}
        onChange={(e) => pick(e.target.files?.[0])}
      />
      {shown && <p className="text-destructive text-xs">{shown}</p>}
    </div>
  );
}
