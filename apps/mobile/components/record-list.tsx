import {
  Button,
  ContentUnavailableView,
  HStack,
  Host,
  Image,
  List,
  ProgressView,
  Section,
  Spacer,
  Text,
  VStack,
} from "@expo/ui/swift-ui";
import {
  font,
  foregroundStyle,
  frame,
  lineLimit,
  onAppear,
  refreshable,
} from "@expo/ui/swift-ui/modifiers";
import type { RecordItem, TypeDef } from "@scrapbook/contract";
import type { FieldDef } from "@scrapbook/fields/defs";
import { keepPreviousData, useInfiniteQuery, type InfiniteData } from "@tanstack/react-query";
import { router } from "expo-router";
import { View } from "react-native";

import { summaryFields, summaryLine } from "@/fields/format";
import { ImageThumbnail, imageUrl } from "@/fields/image";
import { errorMessage } from "@/lib/errors";
import { client, orpc, queryClient } from "@/lib/orpc";

const secondary = foregroundStyle({ type: "hierarchical", style: "secondary" });
const primary = foregroundStyle({ type: "hierarchical", style: "primary" });
const subheadline = font({ textStyle: "subheadline" });

const PAGE_SIZE = 50;

type Page = { items: RecordItem[]; total: number };

/**
 * Records as a native list: title, a summary line, a thumbnail from the type's first image
 * field, an invalid marker; tap to edit, swipe to delete, pull to refresh. Loads a page at a
 * time and fetches the next one when the end of the list scrolls into view. Used per type and
 * for "needs fixing" across types.
 */
export function RecordList({
  typeId,
  needsFixing,
  search,
  types,
}: {
  typeId?: string;
  needsFixing?: boolean;
  search: string;
  /** For summary fields (and the type name when listing across types). */
  types: TypeDef[];
}) {
  const query = { typeId, needsFixing, search: search.trim() || undefined };
  const infinite = {
    input: (offset: number) => ({ ...query, limit: PAGE_SIZE, offset }),
    initialPageParam: 0,
  };
  const records = useInfiniteQuery({
    ...orpc.records.list.infiniteOptions({
      ...infinite,
      // Offset of the next page: everything loaded so far, until the server's total.
      getNextPageParam: (last, _all, offset) => {
        const next = offset + last.items.length;
        return last.items.length > 0 && next < last.total ? next : undefined;
      },
    }),
    placeholderData: keepPreviousData,
  });
  const listKey = orpc.records.list.infiniteKey(infinite);

  // Offset paging can repeat a row when records are added between pages; keep the first.
  const seen = new Set<string>();
  const items: RecordItem[] = [];
  for (const page of records.data?.pages ?? []) {
    for (const r of page.items) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      items.push(r);
    }
  }
  const pageCount = records.data?.pages.length ?? 0;

  const typeById = new Map(types.map((t) => [t.id, t]));
  const imageFieldByType = new Map<string, FieldDef | undefined>(
    types.map((t) => [t.id, t.fields.find((f) => f.kind === "image")]),
  );

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: orpc.records.key() });
    await queryClient.invalidateQueries({ queryKey: orpc.types.key() });
  }

  function loadMore() {
    if (records.hasNextPage && !records.isFetchingNextPage && !records.isFetchNextPageError) {
      void records.fetchNextPage();
    }
  }

  async function remove(indices: number[]) {
    const doomed = indices.map((i) => items[i]).filter((r): r is RecordItem => Boolean(r));
    const ids = new Set(doomed.map((r) => r.id));
    // Drop the rows right away so the swipe animation lands; refetch after.
    queryClient.setQueryData(listKey, (old: InfiniteData<Page, number> | undefined) =>
      old
        ? {
            ...old,
            pages: old.pages.map((p) => ({
              items: p.items.filter((r) => !ids.has(r.id)),
              total: p.total - ids.size,
            })),
          }
        : old,
    );
    try {
      await Promise.all(doomed.map((r) => client.records.delete({ id: r.id })));
    } finally {
      await refresh();
    }
  }

  function row(record: RecordItem) {
    const type = record.typeId ? typeById.get(record.typeId) : undefined;
    const summary = type ? summaryLine(record, summaryFields(type.fields, type.settings)) : "";
    const subtitle = [typeId ? null : type?.name, summary].filter(Boolean).join(" · ");
    const imageField = record.typeId ? imageFieldByType.get(record.typeId) : undefined;
    const thumbnail = imageField ? imageUrl(record.data[imageField.key]) : undefined;
    return (
      <Button onPress={() => router.push(`/record/${record.id}`)} modifiers={[primary]}>
        <HStack spacing={10}>
          {thumbnail ? <ImageThumbnail key={thumbnail} url={thumbnail} size={40} /> : null}
          <VStack alignment="leading" spacing={2}>
            <Text modifiers={[lineLimit(1)]}>{record.title ?? "Untitled"}</Text>
            {subtitle ? (
              <Text modifiers={[secondary, subheadline, lineLimit(1)]}>{subtitle}</Text>
            ) : null}
          </VStack>
          <Spacer />
          {record.valid ? null : (
            <Image systemName="exclamationmark.triangle.fill" color="orange" size={15} />
          )}
        </HStack>
      </Button>
    );
  }

  /** The last row while more pages remain: a spinner that loads the next page on appearing. */
  function footerRow() {
    if (!records.hasNextPage) return null;
    if (records.isFetchNextPageError) {
      return (
        <Button
          label="Couldn't load more. Retry"
          systemImage="arrow.clockwise"
          onPress={() => void records.fetchNextPage()}
        />
      );
    }
    return (
      // Keyed by page count so it's a new view after each page and `onAppear` fires again
      // even if it never left the screen.
      <HStack key={`more-${pageCount}`} modifiers={[onAppear(loadMore)]}>
        <Spacer />
        <ProgressView modifiers={[frame({ height: 28 })]} />
        <Spacer />
      </HStack>
    );
  }

  const empty = records.isSuccess && items.length === 0;

  return (
    <View className="flex-1">
      <Host style={{ flex: 1 }}>
        {records.error && !records.data ? (
          <VStack>
            <ContentUnavailableView
              title="Couldn't load records"
              systemImage="wifi.exclamationmark"
              description={errorMessage(records.error)}
            />
            <Button
              label="Try again"
              systemImage="arrow.clockwise"
              onPress={() => void records.refetch()}
            />
          </VStack>
        ) : empty ? (
          <ContentUnavailableView
            title={search ? "No results" : needsFixing ? "Nothing to fix" : "No records yet"}
            systemImage={search ? "magnifyingglass" : needsFixing ? "checkmark.seal" : "tray"}
            description={search ? `Nothing matches “${search}”.` : undefined}
          />
        ) : (
          <List modifiers={[refreshable(refresh)]}>
            <Section>
              <List.ForEach
                data={items}
                keyExtractor={(r) => r.id}
                onDelete={(indices) => void remove(indices)}
              >
                {({ item }) => row(item)}
              </List.ForEach>
              {footerRow()}
            </Section>
          </List>
        )}
      </Host>
    </View>
  );
}
