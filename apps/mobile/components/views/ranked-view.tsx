import { Button, ContextMenu, Host, List, Section, Text } from "@expo/ui/swift-ui";
import { environment, refreshable } from "@expo/ui/swift-ui/modifiers";
import type { RecordItem } from "@scrapbook/contract";
import { moveInOrder } from "@scrapbook/fields/views";

import { RecordRow } from "@/components/record-row";
import { summaryLine } from "@/fields/format";
import { rankOf } from "@/fields/rank";
import { client } from "@/lib/orpc";

import {
  ViewFrame,
  boundField,
  footerNote,
  limitNote,
  refreshRecords,
  shownFields,
  useViewRecords,
  write,
  type ViewProps,
} from "./shared";

/**
 * Ranked: records in rank order (lowest first), unranked ones after in their own section.
 * In edit mode the ranked rows drag; any row also has context actions. Every change sends
 * the full new order to `records.rank`, which writes ranks 1…n.
 */
export function RankedView(props: ViewProps & { editing: boolean }) {
  const { type, view, editing } = props;
  const { query, items, total, patch } = useViewRecords(props);
  const field = boundField(type, view.config.rank);
  if (!field) return null;
  const key = field.key;
  const shown = shownFields(type, view, [field]);

  const ranked = items
    .filter((r) => rankOf(r.data[key]) !== null)
    .sort((a, b) => (rankOf(a.data[key]) ?? 0) - (rankOf(b.data[key]) ?? 0));
  const unranked = items.filter((r) => rankOf(r.data[key]) === null);
  const rankedIds = ranked.map((r) => r.id);

  function reorder(movedId: string, toIndex: number) {
    const ids = moveInOrder(rankedIds, movedId, toIndex);
    if (ids.length === rankedIds.length && ids.every((id, i) => id === rankedIds[i])) return;
    const position = new Map(ids.map((id, i) => [id, i + 1]));
    patch((r) => {
      const rank = position.get(r.id);
      return rank === undefined ? r : { ...r, data: { ...r.data, [key]: rank } };
    });
    void write(() => client.records.rank({ typeId: type.id, field: key, ids }));
  }

  /** SwiftUI's destination counts positions before the moved row is taken out. */
  function onMove(from: number[], destination: number) {
    const index = from[0];
    const id = index === undefined ? undefined : rankedIds[index];
    if (index === undefined || !id) return;
    reorder(id, destination > index ? destination - 1 : destination);
  }

  function rankedRow(r: RecordItem, index: number) {
    const last = rankedIds.length - 1;
    const row = <RecordRow record={r} leading={`${index + 1}.`} subtitle={summaryLine(r, shown)} />;
    // While editing, rows drag by their handles; a context menu's long-press would compete.
    if (editing) return row;
    return (
      <ContextMenu key={r.id}>
        <ContextMenu.Items>
          <Button
            label="Move to top"
            systemImage="arrow.up.to.line"
            onPress={() => reorder(r.id, 0)}
          />
          {index > 0 ? (
            <Button
              label="Move up"
              systemImage="arrow.up"
              onPress={() => reorder(r.id, index - 1)}
            />
          ) : null}
          {index < last ? (
            <Button
              label="Move down"
              systemImage="arrow.down"
              onPress={() => reorder(r.id, index + 1)}
            />
          ) : null}
          <Button
            label="Move to bottom"
            systemImage="arrow.down.to.line"
            onPress={() => reorder(r.id, last)}
          />
        </ContextMenu.Items>
        <ContextMenu.Trigger>{row}</ContextMenu.Trigger>
      </ContextMenu>
    );
  }

  function unrankedRow(r: RecordItem) {
    return (
      <ContextMenu key={r.id}>
        <ContextMenu.Items>
          <Button
            label="Rank first"
            systemImage="arrow.up.to.line"
            onPress={() => reorder(r.id, 0)}
          />
          <Button
            label="Rank last"
            systemImage="arrow.down.to.line"
            onPress={() => reorder(r.id, rankedIds.length)}
          />
        </ContextMenu.Items>
        <ContextMenu.Trigger>
          <RecordRow record={r} subtitle={summaryLine(r, shown)} />
        </ContextMenu.Trigger>
      </ContextMenu>
    );
  }

  const footer = footerNote(limitNote(items.length, total));

  return (
    <ViewFrame query={query}>
      <Host style={{ flex: 1 }}>
        <List
          modifiers={[
            refreshable(refreshRecords),
            environment("editMode", editing ? "active" : "inactive"),
          ]}
        >
          <Section
            footer={
              unranked.length
                ? undefined
                : (footer ?? <Text>Tap Edit to drag, or long-press a row.</Text>)
            }
          >
            {ranked.length === 0 ? (
              <Text>
                {unranked.length
                  ? "Nothing ranked yet. Long-press a record below to rank it."
                  : "No records yet."}
              </Text>
            ) : (
              <List.ForEach data={ranked} keyExtractor={(r) => r.id} onMove={onMove}>
                {({ item, index }) => rankedRow(item, index)}
              </List.ForEach>
            )}
          </Section>
          {unranked.length ? (
            <Section title={`Unranked · ${unranked.length}`} footer={footer}>
              {unranked.map(unrankedRow)}
            </Section>
          ) : null}
        </List>
      </Host>
    </ViewFrame>
  );
}
