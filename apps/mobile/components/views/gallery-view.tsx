import type { RecordItem } from "@scrapbook/contract";
import { router } from "expo-router";
import { useState } from "react";
import { FlatList, Image, Pressable, RefreshControl, Text, View } from "react-native";

import { summaryLine } from "@/fields/format";
import { imageUrl } from "@/fields/image";

import {
  ViewFrame,
  boundField,
  limitNote,
  refreshRecords,
  shownFields,
  useViewRecords,
  type ViewProps,
} from "./shared";

/** Gallery: a two-column grid of cards with the bound picture, or the title when there's none. */
export function GalleryView(props: ViewProps) {
  const { type, view } = props;
  const { query, items, total } = useViewRecords(props);
  const [refreshing, setRefreshing] = useState(false);
  const imageField = boundField(type, view.config.image);
  const shown = shownFields(type, view, [imageField]);

  async function refresh() {
    setRefreshing(true);
    try {
      await refreshRecords();
    } finally {
      setRefreshing(false);
    }
  }

  const note = limitNote(items.length, total);

  return (
    <ViewFrame query={query}>
      <FlatList
        data={items}
        keyExtractor={(r) => r.id}
        numColumns={2}
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1 bg-neutral-100 dark:bg-black"
        contentContainerClassName="p-3 gap-3"
        columnWrapperClassName="gap-3"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
        ListEmptyComponent={
          <Text className="mt-16 text-center text-base text-neutral-500">No records yet</Text>
        }
        ListFooterComponent={
          note ? <Text className="py-2 text-center text-sm text-neutral-500">{note}</Text> : null
        }
        renderItem={({ item }) => (
          <Card
            record={item}
            picture={imageField ? imageUrl(item.data[imageField.key]) : undefined}
            subtitle={summaryLine(item, shown)}
          />
        )}
      />
    </ViewFrame>
  );
}

function Card({
  record,
  picture,
  subtitle,
}: {
  record: RecordItem;
  picture: string | undefined;
  subtitle: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const showPicture = picture && failed !== picture;
  const title = record.title ?? "Untitled";
  return (
    <Pressable
      onPress={() => router.push(`/record/${record.id}`)}
      accessibilityRole="button"
      accessibilityLabel={title}
      className="flex-1 overflow-hidden rounded-2xl bg-white active:opacity-70 dark:bg-neutral-900"
    >
      <View className="aspect-square w-full bg-neutral-200 dark:bg-neutral-800">
        {showPicture ? (
          <Image
            source={{ uri: picture }}
            resizeMode="cover"
            accessibilityIgnoresInvertColors
            className="h-full w-full"
            onError={() => setFailed(picture)}
          />
        ) : (
          <View className="flex-1 justify-center p-3">
            <Text
              numberOfLines={4}
              className="text-xl font-semibold text-neutral-500 dark:text-neutral-400"
            >
              {title}
            </Text>
          </View>
        )}
      </View>
      <View className="gap-0.5 p-2.5">
        <View className="flex-row items-center gap-1">
          <Text
            numberOfLines={1}
            className="flex-1 text-[15px] font-medium text-black dark:text-white"
          >
            {title}
          </Text>
          {record.valid ? null : <Text className="text-xs text-orange-500">⚠︎</Text>}
        </View>
        {subtitle ? (
          <Text numberOfLines={1} className="text-[13px] text-neutral-500">
            {subtitle}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}
