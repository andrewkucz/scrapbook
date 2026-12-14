import type { RecordItem, TypeDef } from "@scrapbook/contract";
import type { ViewConfig } from "@scrapbook/fields/views";

import { RecordsTable, type SortState } from "@/components/records-table";
import { shownFields } from "@/lib/views";

import { useOpenRecord } from "./use-view-records";

/**
 * A saved table: the view's shown fields as columns. Clicking a header re-sorts for this
 * visit only (`sort` / `onSort` come from the parent); the saved sort is the default.
 */
export function TableView({
  type,
  records,
  config,
  sort,
  onSort,
}: {
  type: TypeDef;
  records: RecordItem[];
  config: ViewConfig;
  sort: SortState;
  onSort: (sort: SortState) => void;
}) {
  const open = useOpenRecord();
  return (
    <div className="border">
      <RecordsTable
        type={type}
        fields={shownFields(config, type.fields)}
        records={records}
        sort={sort}
        onSort={onSort}
        onOpen={open}
      />
    </div>
  );
}
