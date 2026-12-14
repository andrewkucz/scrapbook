import type { RecordItem, TypeDef } from "@scrapbook/contract";
import type { ViewConfig } from "@scrapbook/fields/views";
import type { QueryKey } from "@tanstack/react-query";
import { ClientOnly } from "@tanstack/react-router";
import { Suspense, lazy, useMemo } from "react";

import Loader from "@/components/loader";
import {
  asDateOnly,
  calendarEvents,
  fieldById,
  patchRecordData,
  rescheduleData,
  toDateOnly,
} from "@/lib/views";
import { client } from "@/utils/orpc";

import { useOpenRecord, useOptimisticWrite } from "./use-view-records";

const CalendarCanvas = lazy(() => import("./calendar-canvas"));

/** Records on their date (and end date); drag an event to another day to reschedule it. */
export function CalendarView({
  type,
  records,
  config,
  queryKey,
}: {
  type: TypeDef;
  records: RecordItem[];
  config: ViewConfig;
  queryKey: QueryKey;
}) {
  const dateKey = fieldById(type.fields, config.date)?.key ?? "";
  const endKey = fieldById(type.fields, config.endDate)?.key;
  const { events, undated } = useMemo(
    () => calendarEvents(records, dateKey, endKey),
    [records, dateKey, endKey],
  );
  const open = useOpenRecord();
  const write = useOptimisticWrite(queryKey, type.id);

  const onMove = (id: string, start: Date, revert: () => void) => {
    const record = records.find((r) => r.id === id);
    const day = toDateOnly(start);
    if (!record || asDateOnly(record.data[dateKey]) === day) return;
    const patch = rescheduleData(record, dateKey, day, endKey);
    write.mutate(
      {
        apply: (list) => patchRecordData(list, id, patch),
        run: () => client.records.update({ id, data: patch }),
      },
      { onError: revert },
    );
  };

  return (
    <div className="grid gap-2">
      {undated > 0 && (
        <p className="text-muted-foreground text-sm">
          {undated} record{undated === 1 ? " has" : "s have"} no date and{" "}
          {undated === 1 ? "isn't" : "aren't"} shown.
        </p>
      )}
      <ClientOnly fallback={<Loader />}>
        <Suspense fallback={<Loader />}>
          <CalendarCanvas events={events} onOpen={(id) => open({ id })} onMove={onMove} />
        </Suspense>
      </ClientOnly>
    </div>
  );
}
