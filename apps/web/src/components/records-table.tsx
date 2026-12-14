import type { RecordItem, TypeDef } from "@scrapbook/contract";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scrapbook/ui/components/table";
import { cn } from "@scrapbook/ui/lib/utils";
import type { FieldDef } from "@scrapbook/fields/defs";
import { type ColumnDef, tableFeatures, useTable } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, CircleAlert } from "lucide-react";
import { useMemo } from "react";

import { FieldCell, uiFor } from "@/fields/registry";

type ColumnMeta = { sortKey?: string; className?: string };
const features = tableFeatures({ columnMeta: {} as ColumnMeta });
type Column = ColumnDef<typeof features, RecordItem>;

export type SortState = { sort: string; dir: "asc" | "desc" };

function fieldColumn(field: FieldDef): Column {
  return {
    id: field.key,
    header: field.name,
    accessorFn: (r) => r.data[field.key],
    cell: ({ row }) => (
      <FieldCell field={field} value={row.original.data[field.key]} record={row.original} />
    ),
    meta: { sortKey: uiFor(field.kind).sortable ? field.key : undefined },
  };
}

const validColumn: Column = {
  id: "_valid",
  header: "",
  cell: ({ row }) =>
    row.original.valid ? null : (
      <span title={row.original.issues.map((i) => i.message).join("\n")}>
        <CircleAlert className="text-destructive size-4" aria-label="Needs fixing" />
      </span>
    ),
  meta: { className: "w-6" },
};

const updatedColumn: Column = {
  id: "_updatedAt",
  header: "Updated",
  accessorFn: (r) => r.updatedAt,
  cell: ({ row }) => (
    <span className="text-muted-foreground whitespace-nowrap">
      {new Date(row.original.updatedAt).toLocaleDateString()}
    </span>
  ),
  meta: { sortKey: "_updatedAt" },
};

const EMPTY: RecordItem[] = [];

/**
 * Records of one type; sorting and paging happen on the server. `fields` picks the columns
 * (a saved view's shown fields); by default every visible field.
 */
export function RecordsTable({
  type,
  fields,
  records,
  sort,
  onSort,
  onOpen,
}: {
  type: TypeDef;
  fields?: FieldDef[];
  records: RecordItem[] | undefined;
  sort: SortState;
  onSort: (sort: SortState) => void;
  onOpen: (record: RecordItem) => void;
}) {
  const columns = useMemo(
    () => [
      validColumn,
      ...(fields ?? type.fields.filter((f) => !f.hidden)).map(fieldColumn),
      updatedColumn,
    ],
    [fields, type.fields],
  );
  const table = useTable({ features, columns, data: records ?? EMPTY, getRowId: (r) => r.id });

  return (
    <Table>
      <TableHeader>
        {table.getHeaderGroups().map((group) => (
          <TableRow key={group.id}>
            {group.headers.map((header) => {
              const meta = header.column.columnDef.meta;
              const sortKey = meta?.sortKey;
              const active = sortKey && sort.sort === sortKey;
              return (
                <TableHead key={header.id} className={meta?.className}>
                  {sortKey ? (
                    <button
                      type="button"
                      className={cn("inline-flex items-center gap-1", active && "text-foreground")}
                      onClick={() =>
                        onSort({
                          sort: sortKey,
                          dir: active && sort.dir === "asc" ? "desc" : "asc",
                        })
                      }
                    >
                      <table.FlexRender header={header} />
                      {active &&
                        (sort.dir === "asc" ? (
                          <ArrowUp className="size-3" />
                        ) : (
                          <ArrowDown className="size-3" />
                        ))}
                    </button>
                  ) : (
                    <table.FlexRender header={header} />
                  )}
                </TableHead>
              );
            })}
          </TableRow>
        ))}
      </TableHeader>
      <TableBody>
        {table.getRowModel().rows.map((row) => (
          <TableRow
            key={row.id}
            className={cn("cursor-pointer", !row.original.valid && "bg-destructive/5")}
            onClick={() => onOpen(row.original)}
          >
            {row.getAllCells().map((cell) => (
              <TableCell key={cell.id} className={cell.column.columnDef.meta?.className}>
                <table.FlexRender cell={cell} />
              </TableCell>
            ))}
          </TableRow>
        ))}
        {records?.length === 0 && (
          <TableRow>
            <TableCell colSpan={columns.length} className="text-muted-foreground py-6 text-center">
              No records.
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  );
}
