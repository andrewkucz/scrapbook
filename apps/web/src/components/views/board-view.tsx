import type { RecordItem, TypeDef } from "@scrapbook/contract";
import type { FieldDef } from "@scrapbook/fields/defs";
import type { ViewConfig } from "@scrapbook/fields/views";
import {
  type Announcements,
  type CollisionDetection,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type KeyboardCoordinateGetter,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { cn } from "@scrapbook/ui/lib/utils";
import { type QueryKey } from "@tanstack/react-query";
import { GripVertical } from "lucide-react";
import { useId, useMemo, useState } from "react";

import {
  type BoardColumn,
  boardColumns,
  columnId,
  columnKey,
  fieldById,
  patchRecordData,
  cardFields,
} from "@/lib/views";
import { client } from "@/utils/orpc";

import { keyboardListener, pointerListeners } from "./dnd";
import { RecordFieldLines, RecordTitleLink } from "./record-card";
import { useOpenRecord, useOptimisticWrite } from "./use-view-records";

/** Pointer first; keyboard drags have no pointer, so fall back to overlap. */
const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length ? hits : rectIntersection(args);
};

/** Left/right arrows jump the card to the neighbouring column. */
const columnKeyboard: KeyboardCoordinateGetter = (event, { context }) => {
  const { collisionRect, droppableRects, droppableContainers } = context;
  if (event.code !== "ArrowLeft" && event.code !== "ArrowRight") return undefined;
  event.preventDefault();
  if (!collisionRect) return undefined;
  const center = collisionRect.left + collisionRect.width / 2;
  const rects = droppableContainers
    .getEnabled()
    .flatMap((c) => droppableRects.get(c.id) ?? [])
    .map((r) => ({ left: r.left, center: r.left + r.width / 2, width: r.width }))
    .sort((a, b) => a.center - b.center);
  const target =
    event.code === "ArrowRight"
      ? rects.find((r) => r.center > center + 1)
      : rects.filter((r) => r.center < center - 1).at(-1);
  if (!target) return undefined;
  return { x: target.center - collisionRect.width / 2, y: collisionRect.top };
};

/** One column per choice of the group field plus "None"; drag a card to change its value. */
export function BoardView({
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
  const fields = type.fields;
  const group = fieldById(fields, config.groupBy);
  const choices = group && "choices" in group.options ? group.options.choices : [];
  const groupKey = group?.key ?? "";
  const columns = useMemo(
    () => boardColumns(choices, groupKey, records, config.hideEmptyGroups),
    [choices, groupKey, records, config.hideEmptyGroups],
  );
  const shown = cardFields(type, config, 2, [config.groupBy]);
  const write = useOptimisticWrite(queryKey, type.id);
  const [activeId, setActiveId] = useState<string | null>(null);

  const dndId = useId();
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: columnKeyboard }),
  );

  const byId = new Map(records.map((r) => [r.id, r]));
  const titleOf = (id: string | number) => byId.get(String(id))?.title || "Untitled";
  const labelOf = (id: string | number) =>
    columns.find((c) => columnId(c.key) === String(id))?.label ?? "a column";
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${titleOf(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over ? `${titleOf(active.id)} is over ${labelOf(over.id)}.` : undefined,
    onDragEnd: ({ active, over }) =>
      over
        ? `${titleOf(active.id)} moved to ${labelOf(over.id)}.`
        : `${titleOf(active.id)} dropped.`,
    onDragCancel: ({ active }) => `Moving ${titleOf(active.id)} was cancelled.`,
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setActiveId(null);
    const record = byId.get(String(active.id));
    if (!record || !over || !group) return;
    const target = columnKey(String(over.id));
    const current = record.data[groupKey];
    if ((typeof current === "string" && current ? current : null) === target) return;
    const patch = { [groupKey]: target };
    write.mutate({
      apply: (list) => patchRecordData(list, record.id, patch),
      run: () => client.records.update({ id: record.id, data: patch }),
    });
  };

  const active = activeId ? byId.get(activeId) : undefined;

  return (
    <DndContext
      // A stable id keeps dnd-kit's aria ids the same in SSR and hydration.
      id={dndId}
      sensors={sensors}
      collisionDetection={collision}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable:
            "To move a card, press space or enter. Use the left and right arrow keys to pick a column, then space or enter to drop it, or escape to cancel.",
        },
      }}
      onDragStart={({ active }) => setActiveId(String(active.id))}
      onDragCancel={() => setActiveId(null)}
      onDragEnd={onDragEnd}
    >
      <div className="flex items-start gap-3 overflow-x-auto pb-2">
        {columns.map((col) => (
          <Column key={columnId(col.key)} column={col}>
            {col.records.map((r) => (
              <Card key={r.id} record={r} fields={shown} />
            ))}
          </Column>
        ))}
        {columns.length === 0 && (
          <p className="text-muted-foreground text-sm">No records in any column.</p>
        )}
      </div>
      <DragOverlay>
        {active ? <CardBody record={active} fields={shown} lifted /> : null}
      </DragOverlay>
    </DndContext>
  );
}

function Column({ column, children }: { column: BoardColumn; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: columnId(column.key) });
  return (
    <section
      ref={setNodeRef}
      aria-label={column.label}
      className={cn(
        "bg-muted/40 grid w-72 shrink-0 content-start gap-2 border p-2 transition-colors",
        isOver && "border-foreground/40 bg-muted",
      )}
    >
      <h3 className="flex items-center gap-2 px-1 text-sm font-medium">
        {column.color && (
          <span
            className="size-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: column.color }}
            aria-hidden
          />
        )}
        <span className={cn("truncate", column.unknown && "text-destructive")}>
          {column.label}
          {column.unknown && " (not a choice)"}
        </span>
        <span className="text-muted-foreground ml-auto text-xs tabular-nums">
          {column.records.length}
        </span>
      </h3>
      {children}
      {column.records.length === 0 && (
        <p className="text-muted-foreground border border-dashed py-4 text-center text-xs">
          Drop here
        </p>
      )}
    </section>
  );
}

function Card({ record, fields }: { record: RecordItem; fields: FieldDef[] }) {
  const open = useOpenRecord();
  const { setNodeRef, setActivatorNodeRef, listeners, attributes, isDragging } = useDraggable({
    id: record.id,
  });
  return (
    <div
      ref={setNodeRef}
      // Mouse and touch drag the whole card; the keyboard drags from the grip, so Enter on
      // the title link still opens the record.
      {...pointerListeners(listeners)}
      onClick={() => open(record)}
      className={cn("cursor-pointer", isDragging && "opacity-40")}
    >
      <CardBody
        record={record}
        fields={fields}
        handle={
          <button
            ref={setActivatorNodeRef}
            type="button"
            {...attributes}
            onKeyDown={keyboardListener(listeners)}
            onClick={(e) => e.stopPropagation()}
            aria-label={`Move ${record.title || "Untitled"}`}
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring -ml-1 shrink-0 cursor-grab outline-none focus-visible:ring-2"
          >
            <GripVertical className="size-4" />
          </button>
        }
      />
    </div>
  );
}

function CardBody({
  record,
  fields,
  handle,
  lifted,
}: {
  record: RecordItem;
  fields: FieldDef[];
  handle?: React.ReactNode;
  lifted?: boolean;
}) {
  return (
    <div
      className={cn(
        "bg-card grid gap-2 border p-2 text-sm",
        lifted ? "cursor-grabbing shadow-lg" : "hover:border-foreground/30",
      )}
    >
      <div className="flex items-start gap-1">
        {handle ?? <GripVertical className="text-muted-foreground -ml-1 size-4 shrink-0" />}
        <RecordTitleLink record={record} className="min-w-0 break-words" />
      </div>
      <RecordFieldLines record={record} fields={fields} />
    </div>
  );
}
