import { Button, ContextMenu, Host, List, Menu, Section } from "@expo/ui/swift-ui";
import { refreshable } from "@expo/ui/swift-ui/modifiers";
import type { RecordItem } from "@scrapbook/contract";
import type { Choice } from "@scrapbook/fields/defs";

import { RecordRow } from "@/components/record-row";
import { summaryLine } from "@/fields/format";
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

interface Group {
  /** Choice key; null for "None"; the raw value for one that isn't a choice. */
  key: string | null;
  label: string;
  items: RecordItem[];
}

/**
 * Board: one section per choice of the group field (status or select), in choice order, plus
 * "None". Long-press a record to move it to another group (an ordinary `records.update`).
 */
export function BoardView(props: ViewProps) {
  const { type, view } = props;
  const { query, items, total, patch } = useViewRecords(props);
  const field = boundField(type, view.config.groupBy);
  if (!field || (field.kind !== "status" && field.kind !== "select")) return null;
  const choices: Choice[] = field.options.choices;
  const shown = shownFields(type, view, [field]);

  const byKey = new Map<string | null, RecordItem[]>();
  for (const r of items) {
    const v = r.data[field.key];
    const key = typeof v === "string" && v !== "" ? v : null;
    byKey.set(key, [...(byKey.get(key) ?? []), r]);
  }
  const known = new Set(choices.map((c) => c.key));
  const groups: Group[] = [
    ...choices.map((c) => ({ key: c.key, label: c.label, items: byKey.get(c.key) ?? [] })),
    // Values left over from edited choices keep their own group rather than vanishing.
    ...[...byKey.keys()]
      .filter((k): k is string => k !== null && !known.has(k))
      .map((k) => ({ key: k, label: `${k} (not a choice)`, items: byKey.get(k) ?? [] })),
    { key: null, label: "None", items: byKey.get(null) ?? [] },
  ].filter((g) => !view.config.hideEmptyGroups || g.items.length > 0);

  function move(record: RecordItem, to: string | null) {
    const from = record.data[field?.key ?? ""] ?? null;
    if (!field || from === to) return;
    patch((r) => (r.id === record.id ? { ...r, data: { ...r.data, [field.key]: to } } : r));
    void write(() => client.records.update({ id: record.id, data: { [field.key]: to } }));
  }

  const targets: { key: string | null; label: string }[] = [
    ...choices.map((c) => ({ key: c.key, label: c.label })),
    { key: null, label: "None" },
  ];

  return (
    <ViewFrame query={query}>
      <Host style={{ flex: 1 }}>
        <List modifiers={[refreshable(refreshRecords)]}>
          {groups.map((g, i) => (
            <Section
              key={g.key ?? "\u0000none"}
              title={`${g.label} · ${g.items.length}`}
              footer={
                i === groups.length - 1 ? footerNote(limitNote(items.length, total)) : undefined
              }
            >
              {g.items.map((r) => (
                <ContextMenu key={r.id}>
                  <ContextMenu.Items>
                    <Menu label="Move to…" systemImage="arrow.right.circle">
                      {targets.map((t) => (
                        <Button
                          key={t.key ?? "\u0000none"}
                          label={t.label}
                          systemImage={t.key === g.key ? "checkmark" : undefined}
                          onPress={() => move(r, t.key)}
                        />
                      ))}
                    </Menu>
                  </ContextMenu.Items>
                  <ContextMenu.Trigger>
                    <RecordRow record={r} subtitle={summaryLine(r, shown)} />
                  </ContextMenu.Trigger>
                </ContextMenu>
              ))}
            </Section>
          ))}
        </List>
      </Host>
    </ViewFrame>
  );
}
