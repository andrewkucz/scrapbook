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
} from "@expo/ui/swift-ui";
import { foregroundStyle, lineLimit } from "@expo/ui/swift-ui/modifiers";
import type { RecordRef } from "@scrapbook/contract";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Stack, router } from "expo-router";
import { useState } from "react";

import { errorMessage } from "@/lib/errors";
import { orpc } from "@/lib/orpc";
import { currentRelationPick } from "@/lib/relation-picker";
import { useDebounced } from "@/lib/use-debounced";

const primary = foregroundStyle({ type: "hierarchical", style: "primary" });

/** Pick one or several records of a type for a relation field (opened from the form). */
export default function PickRelationScreen() {
  const [pick] = useState(currentRelationPick);
  const [selected, setSelected] = useState<RecordRef[]>(() => pick?.selected ?? []);
  const [search, setSearch] = useState("");
  const debounced = useDebounced(search);

  const records = useQuery({
    ...orpc.records.list.queryOptions({
      input: {
        typeId: pick?.targetTypeId,
        search: debounced.trim() || undefined,
        sort: "_title",
        dir: "asc",
        limit: 200,
      },
    }),
    enabled: Boolean(pick),
    placeholderData: keepPreviousData,
  });
  const target = useQuery({
    ...orpc.types.get.queryOptions({ input: { id: pick?.targetTypeId ?? "" } }),
    enabled: Boolean(pick),
  });

  function finish(refs: RecordRef[]) {
    pick?.onDone(refs);
    router.back();
  }

  function choose(ref: RecordRef) {
    if (!pick?.multiple) return finish([ref]);
    setSelected((prev) =>
      prev.some((r) => r.id === ref.id) ? prev.filter((r) => r.id !== ref.id) : [...prev, ref],
    );
  }

  const items = records.data?.items ?? [];
  const selectedIds = new Set(selected.map((r) => r.id));

  return (
    <>
      <Stack.Screen
        options={{
          title: pick ? `${pick.title}${target.data ? ` · ${target.data.name}` : ""}` : "",
        }}
      />
      <Stack.SearchBar
        placeholder="Search"
        hideWhenScrolling={false}
        onChangeText={(e) => setSearch(e.nativeEvent.text)}
        onCancelButtonPress={() => setSearch("")}
      />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button onPress={() => router.back()}>Cancel</Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        {pick?.multiple ? (
          <Stack.Toolbar.Button variant="done" onPress={() => finish(selected)}>
            Done
          </Stack.Toolbar.Button>
        ) : (
          <Stack.Toolbar.Button onPress={() => finish([])}>Clear</Stack.Toolbar.Button>
        )}
      </Stack.Toolbar>
      <Host style={{ flex: 1 }}>
        {!pick ? (
          <ContentUnavailableView title="Nothing to pick" systemImage="link" />
        ) : records.error && !records.data ? (
          <ContentUnavailableView
            title="Couldn't load records"
            systemImage="wifi.exclamationmark"
            description={errorMessage(records.error)}
          />
        ) : records.isSuccess && items.length === 0 ? (
          <ContentUnavailableView
            title={debounced ? "No results" : "No records yet"}
            systemImage={debounced ? "magnifyingglass" : "tray"}
          />
        ) : (
          <List>
            <Section>
              <List.ForEach data={items} keyExtractor={(r) => r.id}>
                {({ item }) => (
                  <Button
                    onPress={() => choose({ id: item.id, title: item.title, typeId: item.typeId })}
                    modifiers={[primary]}
                  >
                    <HStack>
                      <Text modifiers={[lineLimit(1)]}>{item.title ?? "Untitled"}</Text>
                      <Spacer />
                      {selectedIds.has(item.id) ? (
                        <Image systemName="checkmark" color="#007AFF" size={16} />
                      ) : null}
                    </HStack>
                  </Button>
                )}
              </List.ForEach>
            </Section>
          </List>
        )}
      </Host>
    </>
  );
}
