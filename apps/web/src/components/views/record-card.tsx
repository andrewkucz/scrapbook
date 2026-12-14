import type { RecordItem } from "@scrapbook/contract";
import type { FieldDef } from "@scrapbook/fields/defs";
import { cn } from "@scrapbook/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { CircleAlert } from "lucide-react";

import { FieldCell } from "@/fields/registry";

const isEmpty = (v: unknown) => v == null || v === "" || (Array.isArray(v) && v.length === 0);

/** A record's title as a link to its page; not natively draggable (cards drag instead). */
export function RecordTitleLink({ record, className }: { record: RecordItem; className?: string }) {
  return (
    <Link
      to="/records/$recordId"
      params={{ recordId: record.id }}
      draggable={false}
      className={cn("font-medium hover:underline", className)}
      onClick={(e) => e.stopPropagation()}
    >
      {record.title || "Untitled"}
      {!record.valid && (
        <CircleAlert
          className="text-destructive ml-1 inline size-3.5 align-[-2px]"
          aria-label="Needs fixing"
        />
      )}
    </Link>
  );
}

/** Shown fields of a record as label/value lines; empty values are left out. */
export function RecordFieldLines({
  record,
  fields,
  className,
}: {
  record: RecordItem;
  fields: FieldDef[];
  className?: string;
}) {
  const lines = fields.filter((f) => !isEmpty(record.data[f.key]));
  if (lines.length === 0) return null;
  return (
    <dl className={cn("grid gap-1 text-xs", className)}>
      {lines.map((f) => (
        <div key={f.id} className="flex min-w-0 items-baseline gap-2">
          <dt className="text-muted-foreground shrink-0">{f.name}</dt>
          <dd className="min-w-0 truncate">
            <FieldCell field={f} value={record.data[f.key]} record={record} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Shown fields inline, without labels (list rows). */
export function RecordFieldInline({ record, fields }: { record: RecordItem; fields: FieldDef[] }) {
  return (
    <>
      {fields
        .filter((f) => !isEmpty(record.data[f.key]))
        .map((f) => (
          <span key={f.id} className="text-muted-foreground min-w-0 truncate text-sm">
            <FieldCell field={f} value={record.data[f.key]} record={record} />
          </span>
        ))}
    </>
  );
}
