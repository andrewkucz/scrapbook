import {
  Button,
  ContentUnavailableView,
  HStack,
  Host,
  Image,
  List,
  Section,
  Spacer,
  Text,
  VStack,
} from "@expo/ui/swift-ui";
import { font, foregroundStyle, lineLimit, refreshable } from "@expo/ui/swift-ui/modifiers";
import type { RecordItem, TypeDef } from "@scrapbook/contract";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { View } from "react-native";

import { summaryFields, summaryLine } from "@/fields/format";
import { errorMessage } from "@/lib/errors";
import { client, orpc, queryClient } from "@/lib/orpc";

const secondary = foregroundStyle({ type: "hierarchical", style: "secondary" });
const primary = foregroundStyle({ type: "hierarchical", style: "primary" });
const subheadline = font({ textStyle: "subheadline" });

const LIMIT = 200;

/**
 * Records as a native list: title, a summary line, an invalid marker; tap to edit,
 * swipe to delete, pull to refresh. Used per type and for "needs fixing" across types.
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
  const input = { typeId, needsFixing, search: search.trim() || undefined, limit: LIMIT };
  const records = useQuery({
    ...orpc.records.list.queryOptions({ input }),
    placeholderData: keepPreviousData,
  });
  const listKey = orpc.records.list.queryKey({ input });
  const items = records.data?.items ?? [];
  const typeById = new Map(types.map((t) => [t.id, t]));

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: orpc.records.key() });
    await queryClient.invalidateQueries({ queryKey: orpc.types.key() });
  }

  async function remove(indices: number[]) {
    const doomed = indices.map((i) => items[i]).filter((r): r is RecordItem => Boolean(r));
    const ids = new Set(doomed.map((r) => r.id));
    // Drop the rows right away so the swipe animation lands; refetch after.
    queryClient.setQueryData(listKey, (old) =>
      old ? { items: old.items.filter((r) => !ids.has(r.id)), total: old.total - ids.size } : old,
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
    return (
      <Button onPress={() => router.push(`/record/${record.id}`)} modifiers={[primary]}>
        <HStack spacing={10}>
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

  const empty = records.isSuccess && items.length === 0;

  return (
    <View className="flex-1">
      <Host style={{ flex: 1 }}>
        {records.error && !records.data ? (
          <ContentUnavailableView
            title="Couldn't load records"
            systemImage="wifi.exclamationmark"
            description={errorMessage(records.error)}
          />
        ) : empty ? (
          <ContentUnavailableView
            title={search ? "No results" : needsFixing ? "Nothing to fix" : "No records yet"}
            systemImage={search ? "magnifyingglass" : needsFixing ? "checkmark.seal" : "tray"}
            description={search ? `Nothing matches “${search}”.` : undefined}
          />
        ) : (
          <List modifiers={[refreshable(refresh)]}>
            <Section
              footer={
                records.data && records.data.total > items.length ? (
                  <Text>{`Showing ${items.length} of ${records.data.total}`}</Text>
                ) : undefined
              }
            >
              <List.ForEach
                data={items}
                keyExtractor={(r) => r.id}
                onDelete={(indices) => void remove(indices)}
              >
                {({ item }) => row(item)}
              </List.ForEach>
            </Section>
          </List>
        )}
      </Host>
    </View>
  );
}
