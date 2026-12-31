import type { TypeDef, View } from "@scrapbook/contract";
import { filterField, filterText } from "@scrapbook/fields/filters";
import { PAGED_VIEW_KINDS, viewSort } from "@scrapbook/fields/views";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import { TriangleAlert } from "lucide-react";
import { useState } from "react";

import Loader from "@/components/loader";
import { Pager } from "@/components/pager";
import type { SortState } from "@/components/records-table";
import { VIEW_LIMIT, viewPageSize } from "@/lib/views";

import { BoardView } from "./board-view";
import { CalendarView } from "./calendar-view";
import { GalleryView } from "./gallery-view";
import { ListView } from "./list-view";
import { MapView } from "./map-view";
import { RankedView } from "./ranked-view";
import { TableView } from "./table-view";
import { useViewRecords } from "./use-view-records";

/** A saved view of a type's records, or what to fix when its fields changed under it. */
export function ViewBody({
  type,
  view,
  page,
  onPage,
  onFix,
}: {
  type: TypeDef;
  view: View;
  /** Zero-based; for kinds shown a page at a time. */
  page: number;
  onPage: (page: number) => void;
  onFix: () => void;
}) {
  if (view.issues.length > 0) {
    return (
      <Alert variant="destructive">
        <TriangleAlert />
        <AlertTitle>This view needs fixing</AlertTitle>
        <AlertDescription>
          <ul className="list-disc pl-4">
            {view.issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </AlertDescription>
        <AlertAction>
          <Button size="sm" variant="outline" onClick={onFix}>
            Fix view
          </Button>
        </AlertAction>
      </Alert>
    );
  }
  // Remount per view so a temporary table sort doesn't leak into another view.
  return <ViewRecords key={view.id} type={type} view={view} page={page} onPage={onPage} />;
}

/** The records a view shows, as that kind of view. Remount it to switch views. */
export function ViewRecords({
  type,
  view,
  page,
  onPage,
}: {
  type: TypeDef;
  view: Pick<View, "kind" | "config">;
  page: number;
  onPage: (page: number) => void;
}) {
  const [sort, setSort] = useState<SortState>();
  const { query, queryKey } = useViewRecords(type, view, { sort, page });
  if (!query.data) return query.isError ? null : <Loader />;
  const { items: records, total } = query.data;
  const fields = type.fields;
  const config = view.config;
  const paged = PAGED_VIEW_KINDS.includes(view.kind);
  const pageSize = viewPageSize(view.kind);
  const filters = (config.filters ?? []).flatMap((filter) => {
    const field = filterField(fields, filter.field, "id");
    return field ? [filterText(filter, field)] : [];
  });

  return (
    <div className="grid gap-2">
      {filters.length > 0 && (
        <p className="text-muted-foreground text-sm">Only records where {filters.join("; ")}.</p>
      )}
      {!paged && total > VIEW_LIMIT && (
        <p className="text-muted-foreground text-sm">
          Showing the first {VIEW_LIMIT} of {total} records. A filter can narrow it down.
        </p>
      )}
      {view.kind === "table" && (
        <TableView
          type={type}
          records={records}
          config={config}
          sort={sort ?? viewSort(config, fields)}
          onSort={(next) => {
            setSort(next);
            onPage(0);
          }}
        />
      )}
      {view.kind === "list" && (
        <ListView
          type={type}
          records={records}
          config={config}
          queryKey={queryKey}
          lastPage={total <= (page + 1) * pageSize}
        />
      )}
      {view.kind === "gallery" && <GalleryView type={type} records={records} config={config} />}
      {view.kind === "board" && (
        <BoardView type={type} records={records} config={config} queryKey={queryKey} />
      )}
      {view.kind === "calendar" && (
        <CalendarView type={type} records={records} config={config} queryKey={queryKey} />
      )}
      {view.kind === "map" && <MapView type={type} records={records} config={config} />}
      {view.kind === "ranked" && (
        <RankedView type={type} records={records} config={config} queryKey={queryKey} />
      )}
      {paged && (total > pageSize || page > 0) && (
        <Pager page={page} pageSize={pageSize} total={total} onPage={onPage} />
      )}
    </div>
  );
}
