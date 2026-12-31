import {
  ContentUnavailableView,
  Host,
  List,
  Section,
  Text,
  TextField,
  useNativeState,
} from "@expo/ui/swift-ui";
import { environment, onSubmit, refreshable, submitLabel } from "@expo/ui/swift-ui/modifiers";
import type { RecordItem, TypeDef } from "@scrapbook/contract";
import { isPlainList, itemFieldOf, itemText } from "@scrapbook/fields/defs";
import { moveInOrder } from "@scrapbook/fields/views";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { Alert } from "react-native";

import { RecordRow } from "@/components/record-row";
import { VIEW_LIMIT, ViewFrame, footerNote, limitNote, write } from "@/components/views/shared";
import { summaryFields, summaryLine } from "@/fields/format";
import { client, orpc, queryClient } from "@/lib/orpc";

async function refresh() {
  await queryClient.invalidateQueries({ queryKey: orpc.records.key() });
  await queryClient.invalidateQueries({ queryKey: orpc.types.key() });
}

/**
 * A type kept as a list (ADR 0043): its display field as lines in their manual order, with a
 * line at the end to add more. Tapping an item edits its text, or opens the record once the
 * list has other fields; swipe deletes, and edit mode drags.
 */
export function ItemList({
  type,
  search,
  editing,
}: {
  type: TypeDef;
  search: string;
  editing: boolean;
}) {
  const field = itemFieldOf(type.fields, type.settings);
  const plain = isPlainList(type);
  const summary = summaryFields(type.fields, type.settings);
  const options = orpc.records.list.queryOptions({
    input: {
      typeId: type.id,
      search: search.trim() || undefined,
      sort: "_position",
      dir: "asc",
      limit: VIEW_LIMIT,
    },
  });
  const query = useQuery({ ...options, placeholderData: keepPreviousData });
  const items = query.data?.items ?? [];
  const total = query.data?.total ?? 0;

  /** Changes the cached items right away; the refetch after the write corrects any drift. */
  function change(update: (items: RecordItem[]) => RecordItem[]) {
    queryClient.setQueryData(options.queryKey, (old) =>
      old ? { ...old, items: update(old.items) } : old,
    );
  }

  async function save(run: () => Promise<unknown>) {
    await write(run);
    await queryClient.invalidateQueries({ queryKey: orpc.types.key() });
  }

  function remove(ids: string[]) {
    change((list) => list.filter((r) => !ids.includes(r.id)));
    void save(() => Promise.all(ids.map((id) => client.records.delete({ id }))));
  }

  /** SwiftUI's destination counts positions before the moved row is taken out. */
  function onMove(from: number[], destination: number) {
    const index = from[0];
    const moved = index === undefined ? undefined : items[index];
    if (index === undefined || !moved) return;
    const to = destination > index ? destination - 1 : destination;
    if (to === index) return;
    const order = moveInOrder(
      items.map((r) => r.id),
      moved.id,
      to,
    );
    const byId = new Map(items.map((r) => [r.id, r]));
    change(() => order.flatMap((id) => byId.get(id) ?? []));
    void save(() => client.records.move({ id: moved.id, after: order[to - 1] ?? null }));
  }

  function edit(record: RecordItem) {
    const before = itemText(record, field);
    Alert.prompt(
      "Edit item",
      undefined,
      (typed) => {
        const text = typed.trim();
        if (!text || text === before) return;
        change((list) => list.map((r) => (r.id === record.id ? { ...r, title: text } : r)));
        void save(() => client.records.setText({ id: record.id, text }));
      },
      "plain-text",
      before,
    );
  }

  const note = footerNote(limitNote(items.length, total));

  return (
    <ViewFrame query={query}>
      <Host style={{ flex: 1 }}>
        {search && items.length === 0 ? (
          <ContentUnavailableView
            title="No results"
            systemImage="magnifyingglass"
            description={`Nothing matches “${search}”.`}
          />
        ) : (
          <List
            modifiers={[
              refreshable(refresh),
              environment("editMode", editing ? "active" : "inactive"),
            ]}
          >
            <Section footer={note}>
              <List.ForEach
                data={items}
                keyExtractor={(r) => r.id}
                onDelete={(indices) => remove(indices.flatMap((i) => items[i]?.id ?? []))}
                onMove={onMove}
              >
                {({ item }) => (
                  <RecordRow
                    record={item}
                    subtitle={summaryLine(item, summary)}
                    onPress={plain && item.valid ? () => edit(item) : undefined}
                  />
                )}
              </List.ForEach>
              {field && !search && !editing ? (
                <AddItem
                  onAdd={(text) =>
                    void save(() => client.records.addItems({ typeId: type.id, texts: [text] }))
                  }
                />
              ) : null}
            </Section>
            {!field ? (
              <Section>
                <Text>The display field can't be typed. Pick another one on the web.</Text>
              </Section>
            ) : null}
          </List>
        )}
      </Host>
    </ViewFrame>
  );
}

/** The line at the end of the list: Return adds what's typed and stays for the next one. */
function AddItem({ onAdd }: { onAdd: (text: string) => void }) {
  const text = useNativeState("");
  const ref = useRef<React.ComponentRef<typeof TextField>>(null);
  return (
    <TextField
      ref={ref}
      text={text}
      placeholder="Add an item"
      modifiers={[
        submitLabel("done"),
        onSubmit(() => {
          const typed = text.value.trim();
          if (!typed) return;
          onAdd(typed);
          void ref.current?.clear().then(() => ref.current?.focus());
        }),
      ]}
    />
  );
}
