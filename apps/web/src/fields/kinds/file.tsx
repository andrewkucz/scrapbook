import { MAX_UPLOAD_BYTES } from "@scrapbook/contract";
import { asFileValue, filePath, isImageFile } from "@scrapbook/fields/file";
import type { FileValue } from "@scrapbook/fields/file";
import { Button } from "@scrapbook/ui/components/button";
import { Input } from "@scrapbook/ui/components/input";
import { useMutation } from "@tanstack/react-query";
import { Paperclip, X } from "lucide-react";

import { errorMessage } from "@/lib/errors";
import { formatBytes } from "@/lib/transfer";
import { client } from "@/utils/orpc";

import { RawValue } from "../shared";
import type { FieldKindUi, WidgetProps } from "../types";

function FileLink({ file }: { file: FileValue }) {
  return (
    <a
      href={filePath(file.id)}
      target="_blank"
      rel="noreferrer"
      className="inline-flex max-w-full items-center gap-1 hover:underline"
      onClick={(e) => e.stopPropagation()}
    >
      <Paperclip className="text-muted-foreground size-3.5 shrink-0" />
      <span className="truncate">{file.name}</span>
    </a>
  );
}

/** Uploads as soon as a file is picked; the record only keeps the reference once it's saved. */
function FileWidget({ id, value, onChange, invalid }: WidgetProps<"file">) {
  const file = asFileValue(value);
  const upload = useMutation({
    mutationFn: async (picked: File) => {
      if (picked.size > MAX_UPLOAD_BYTES) {
        throw new Error(`Files can be up to ${formatBytes(MAX_UPLOAD_BYTES)}`);
      }
      return client.files.upload({ file: picked });
    },
    onSuccess: onChange,
  });
  return (
    <div className="grid gap-2">
      {file ? (
        <div className="flex items-center gap-2 text-sm">
          <FileLink file={file} />
          <span className="text-muted-foreground shrink-0">{formatBytes(file.size)}</span>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={`Remove ${file.name}`}
            onClick={() => onChange(null)}
          >
            <X />
          </Button>
        </div>
      ) : (
        value != null && <RawValue value={value} />
      )}
      {file && isImageFile(file) && (
        <img
          src={filePath(file.id)}
          alt=""
          decoding="async"
          className="bg-muted h-24 w-fit max-w-48 object-contain"
        />
      )}
      <Input
        id={id}
        type="file"
        className="max-w-sm"
        aria-label={file ? "Replace the file" : undefined}
        aria-invalid={invalid || upload.isError || undefined}
        disabled={upload.isPending}
        onChange={(e) => {
          const picked = e.target.files?.[0];
          // Cleared so picking the same file again still counts as a change.
          e.target.value = "";
          if (picked) upload.mutate(picked);
        }}
      />
      {upload.isPending && <p className="text-muted-foreground text-xs">Uploading…</p>}
      {upload.isError && <p className="text-destructive text-xs">{errorMessage(upload.error)}</p>}
    </div>
  );
}

export const file: FieldKindUi<"file"> = {
  defaultOptions: () => ({}),
  sortable: false,
  Widget: FileWidget,
  Cell: ({ value }) => {
    if (value == null) return null;
    const v = asFileValue(value);
    if (!v) return <RawValue value={value} />;
    return isImageFile(v) ? (
      <img
        src={filePath(v.id)}
        alt={v.name}
        title={v.name}
        loading="lazy"
        decoding="async"
        className="bg-muted block size-8 object-cover"
      />
    ) : (
      <FileLink file={v} />
    );
  },
};
