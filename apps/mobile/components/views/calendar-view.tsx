import { Host, List, Section, Text } from "@expo/ui/swift-ui";
import { refreshable } from "@expo/ui/swift-ui/modifiers";
import type { RecordItem } from "@scrapbook/contract";

import { RecordRow } from "@/components/record-row";
import { parseIsoDate, toIsoDate } from "@/fields/date";
import { localDay, parseInstant } from "@/fields/datetime";
import { summaryLine } from "@/fields/format";

import {
  ViewFrame,
  boundField,
  footerNote,
  limitNote,
  refreshRecords,
  shownFields,
  useViewRecords,
  type ViewProps,
} from "./shared";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole days from `from` to `to` (both local midnights; DST-safe by rounding). */
function daysBetween(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / DAY_MS);
}

function dayLabel(date: Date, today: Date): string {
  const sameYear = date.getFullYear() === today.getFullYear();
  const text = date.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  });
  const diff = daysBetween(today, date);
  if (diff === 0) return `Today · ${text}`;
  if (diff === 1) return `Tomorrow · ${text}`;
  if (diff === -1) return `Yesterday · ${text}`;
  if (diff > 1) return `${text} · in ${diff} days`;
  return `${text} · ${-diff} days ago`;
}

function shortDate(date: Date): string {
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/**
 * Calendar as an agenda: records grouped by the bound date, upcoming days first (soonest at
 * the top), then past days (most recent first). Records without a date are counted, not shown.
 */
export function CalendarView(props: ViewProps) {
  const { type, view } = props;
  const { query, items, total } = useViewRecords(props);
  const dateField = boundField(type, view.config.date);
  const endField = boundField(type, view.config.endDate);
  if (!dateField) return null;
  const shown = shownFields(type, view, [dateField, endField]);

  const todayIso = toIsoDate(new Date());
  const today = parseIsoDate(todayIso) ?? new Date();
  const byDay = new Map<string, RecordItem[]>();
  let undated = 0;
  for (const r of items) {
    const date = localDay(r.data[dateField.key]);
    if (!date) {
      undated++;
      continue;
    }
    const key = toIsoDate(date);
    byDay.set(key, [...(byDay.get(key) ?? []), r]);
  }
  // Within a day: untimed records first, then by time.
  const timeOf = (r: RecordItem) => parseInstant(r.data[dateField.key])?.getTime() ?? 0;
  for (const list of byDay.values()) list.sort((a, b) => timeOf(a) - timeOf(b));
  const days = [...byDay.keys()];
  const upcoming = days.filter((d) => d >= todayIso).sort();
  const past = days
    .filter((d) => d < todayIso)
    .sort()
    .reverse();
  const ordered = [...upcoming, ...past];

  function subtitle(r: RecordItem): string {
    const end = endField ? localDay(r.data[endField.key]) : null;
    const start = localDay(r.data[dateField?.key ?? ""]);
    const until = end && start && end > start ? `until ${shortDate(end)}` : null;
    const at = parseInstant(r.data[dateField?.key ?? ""])?.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
    return [at, until, summaryLine(r, shown)].filter(Boolean).join(" · ");
  }

  const footer = footerNote(
    undated > 0 && `Not shown: ${undated} without ${dateField.name}.`,
    limitNote(items.length, total),
  );

  return (
    <ViewFrame query={query}>
      <Host style={{ flex: 1 }}>
        <List modifiers={[refreshable(refreshRecords)]}>
          {ordered.length === 0 ? (
            <Section footer={footer}>
              <Text>{`Nothing has ${dateField.name} set yet.`}</Text>
            </Section>
          ) : (
            ordered.map((day, i) => {
              const date = parseIsoDate(day) ?? today;
              return (
                <Section
                  key={day}
                  title={dayLabel(date, today)}
                  footer={i === ordered.length - 1 ? footer : undefined}
                >
                  {(byDay.get(day) ?? []).map((r) => (
                    <RecordRow key={r.id} record={r} subtitle={subtitle(r)} />
                  ))}
                </Section>
              );
            })
          )}
        </List>
      </Host>
    </ViewFrame>
  );
}
