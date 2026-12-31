import {
  Button,
  ContentUnavailableView,
  Host,
  ProgressView,
  Text,
  VStack,
} from "@expo/ui/swift-ui";
import type { RecordItem, TypeDef, View as SavedView } from "@scrapbook/contract";
import { titleFieldOf, type FieldDef } from "@scrapbook/fields/defs";
import { viewFilters, viewSort, type ViewKind } from "@scrapbook/fields/views";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Alert } from "react-native";

import { summaryFields } from "@/fields/format";
import { errorMessage } from "@/lib/errors";
import { orpc, queryClient } from "@/lib/orpc";

/** Views that need all their records load up to this many (ADR 0021). */
export const VIEW_LIMIT = 500;

/** SF Symbols per view kind, for the view switcher. */
export const VIEW_ICON = {
  table: "tablecells",
  list: "list.bullet",
  gallery: "square.grid.2x2",
  board: "rectangle.split.3x1",
  calendar: "calendar",
  map: "map",
  ranked: "list.number",
} as const satisfies Record<ViewKind, string>;

export interface ViewProps {
  type: TypeDef;
  view: SavedView;
  search: string;
}

/** What a saved view asks `records.list` for, besides how many. */
const viewQuery = ({ type, view, search }: ViewProps) => ({
  typeId: type.id,
  search: search.trim() || undefined,
  filters: viewFilters(view.config, type.fields),
  ...viewSort(view.config, type.fields),
});

const PAGE_SIZE = 50;

/** A saved view's records a page at a time, for kinds that don't need all of them. */
export function useViewPages(props: ViewProps) {
  const query = useInfiniteQuery({
    ...orpc.records.list.infiniteOptions({
      input: (offset: number) => ({ ...viewQuery(props), limit: PAGE_SIZE, offset }),
      initialPageParam: 0,
      getNextPageParam: (last, _all, offset) => {
        const next = offset + last.items.length;
        return last.items.length > 0 && next < last.total ? next : undefined;
      },
    }),
    placeholderData: keepPreviousData,
  });
  // Offset paging can repeat a row when records are added between pages; keep the first.
  const byId = new Map<string, RecordItem>();
  for (const r of query.data?.pages.flatMap((p) => p.items) ?? []) {
    if (!byId.has(r.id)) byId.set(r.id, r);
  }
  const loadMore = () => {
    if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
  };
  return { query, items: [...byId.values()], loadMore };
}

/** All of a saved view's records, up to `VIEW_LIMIT`, for kinds that group or place them. */
export function useViewRecords(props: ViewProps) {
  const options = orpc.records.list.queryOptions({
    input: { ...viewQuery(props), limit: VIEW_LIMIT },
  });
  const query = useQuery({ ...options, placeholderData: keepPreviousData });

  /** Changes cached records right away; the refetch after the write corrects any drift. */
  function patch(update: (record: RecordItem) => RecordItem) {
    queryClient.setQueryData(options.queryKey, (old) =>
      old ? { ...old, items: old.items.map(update) } : old,
    );
  }

  return {
    query,
    items: query.data?.items ?? [],
    total: query.data?.total ?? 0,
    patch,
  };
}

export async function refreshRecords() {
  await queryClient.invalidateQueries({ queryKey: orpc.records.key() });
}

/** Runs a write, reports a failure, and refetches either way. */
export async function write(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (e) {
    Alert.alert("Couldn't save", errorMessage(e));
  } finally {
    await refreshRecords();
  }
}

/** The field a binding names (by id). */
export function boundField(type: TypeDef, id: string | undefined): FieldDef | undefined {
  return id ? type.fields.find((f) => f.id === id) : undefined;
}

/**
 * Fields for a record's secondary line: the view's chosen fields when it has some (minus the
 * title and any `skip`), else the type's summary fields.
 */
export function shownFields(
  type: TypeDef,
  view: SavedView,
  skip: (FieldDef | undefined)[] = [],
): FieldDef[] {
  const title = titleFieldOf(type.fields, type.settings);
  const omit = new Set([title, ...skip].filter(Boolean).map((f) => f?.id));
  const chosen = (view.config.fields ?? [])
    .map((id) => type.fields.find((f) => f.id === id))
    .filter((f): f is FieldDef => Boolean(f) && !omit.has(f?.id));
  const fields = chosen.length ? chosen : summaryFields(type.fields, type.settings);
  return fields.filter((f) => !omit.has(f.id)).slice(0, 3);
}

/** Loading and error states shared by the views; renders `children` once records are in. */
export function ViewFrame({
  query,
  children,
}: {
  query: { data: unknown; error: Error | null; refetch: () => Promise<unknown> };
  children: ReactNode;
}) {
  if (query.data) return children;
  return (
    <Host style={{ flex: 1 }}>
      {query.error ? (
        <VStack>
          <ContentUnavailableView
            title="Couldn't load records"
            systemImage="wifi.exclamationmark"
            description={errorMessage(query.error)}
          />
          <Button
            label="Try again"
            systemImage="arrow.clockwise"
            onPress={() => void query.refetch()}
          />
        </VStack>
      ) : (
        <ProgressView />
      )}
    </Host>
  );
}

/** "Showing the first 500 of 812." when a view hit the limit. */
export function limitNote(shown: number, total: number): string | null {
  return total > shown ? `Showing the first ${shown} of ${total}.` : null;
}

/** A section footer from the notes that apply; nothing when none do. */
export function footerNote(...notes: (string | null | false | undefined)[]): ReactNode {
  const text = notes.filter(Boolean).join(" ");
  return text ? <Text>{text}</Text> : undefined;
}
