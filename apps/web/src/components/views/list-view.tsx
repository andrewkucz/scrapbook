import type { RecordItem, TypeDef } from "@scrapbook/contract";
import type { ViewConfig } from "@scrapbook/fields/views";

import { cardFields } from "@/lib/views";

import { RecordFieldInline, RecordTitleLink } from "./record-card";
import { useOpenRecord } from "./use-view-records";

/** Compact title rows with one or two shown fields. */
export function ListView({
  type,
  records,
  config,
}: {
  type: TypeDef;
  records: RecordItem[];
  config: ViewConfig;
}) {
  const open = useOpenRecord();
  const shown = cardFields(type, config, 2).slice(0, 2);
  if (records.length === 0) return <Empty />;
  return (
    <ul className="divide-y border">
      {records.map((r) => (
        <li
          key={r.id}
          className="hover:bg-muted/50 flex cursor-pointer items-baseline gap-4 px-3 py-2"
          onClick={() => open(r)}
        >
          <RecordTitleLink record={r} className="min-w-0 flex-1 truncate" />
          <RecordFieldInline record={r} fields={shown} />
        </li>
      ))}
    </ul>
  );
}

export function Empty() {
  return <p className="text-muted-foreground border py-6 text-center text-sm">No records.</p>;
}
