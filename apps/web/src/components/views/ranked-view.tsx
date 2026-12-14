import type { RecordItem, TypeDef } from "@scrapbook/contract";
import type { FieldDef } from "@scrapbook/fields/defs";
import type { ViewConfig } from "@scrapbook/fields/views";
import {
  type Announcements,
  type CollisionDetection,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { cn } from "@scrapbook/ui/lib/utils";
import type { QueryKey } from "@tanstack/react-query";
import { GripVertical } from "lucide-react";
import { useId, useMemo, useState } from "react";

import { applyRanks, cardFields, fieldById, rankedOrderAfterDrop, splitRanked } from "@/lib/views";
import { client } from "@/utils/orpc";

import { keyboardListener, pointerListeners } from "./dnd";
import { RecordFieldInline, RecordTitleLink } from "./record-card";
import { useOpenRecord, useOptimisticWrite } from "./use-view-records";

const RANKED = "ranked";
const UNRANKED = "unranked";
/** Drop target after the last ranked record ("rank it last"). */
const RANKED_END = "__ranked_end__";

const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length ? hits : closestCenter(args);
};

/**
 * Your own order: ranked records by rank, unranked ones below. Dragging rewrites ranks 1…n
 * (`records.rank`); dragging an unranked record into the list ranks it.
 */
export function RankedView({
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
  const rankField = fieldById(type.fields, config.rank);
  const rankKey = rankField?.key ?? "";
  const { ranked, unranked } = useMemo(() => splitRanked(records, rankKey), [records, rankKey]);
  const rankedIds = ranked.map((r) => r.id);
  const shown = cardFields(type, config, 2, [config.rank]);
  const write = useOptimisticWrite(queryKey, type.id);
  const [activeId, setActiveId] = useState<string | null>(null);

  const dndId = useId();
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const byId = new Map(records.map((r) => [r.id, r]));
  const titleOf = (id: string | number) => byId.get(String(id))?.title || "Untitled";
  const positionOf = (id: string | number) => {
    if (id === RANKED_END) return `position ${ranked.length + 1}`;
    const i = rankedIds.indexOf(String(id));
    return i >= 0 ? `position ${i + 1}` : "the unranked records";
  };
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${titleOf(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over ? `${titleOf(active.id)} is over ${positionOf(over.id)}.` : undefined,
    onDragEnd: ({ active, over }) =>
      over ? `${titleOf(active.id)} dropped at ${positionOf(over.id)}.` : undefined,
    onDragCancel: ({ active }) => `Moving ${titleOf(active.id)} was cancelled.`,
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setActiveId(null);
    if (!over || !rankKey) return;
    const id = String(active.id);
    const overId = String(over.id);
    // Only drops into the ranked list change anything; ranks can be cleared on the record.
    const toIndex = overId === RANKED_END ? rankedIds.length : rankedIds.indexOf(overId);
    if (toIndex < 0) return;
    const fromIndex = rankedIds.indexOf(id);
    if (fromIndex === toIndex) return;
    const ids = rankedOrderAfterDrop(rankedIds, id, toIndex);
    write.mutate({
      apply: (list) => applyRanks(list, rankKey, ids),
      run: () => client.records.rank({ typeId: type.id, field: rankKey, ids }),
    });
  };

  const active = activeId ? byId.get(activeId) : undefined;
  const activeIndex = activeId ? rankedIds.indexOf(activeId) : -1;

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
            "To move a record, press space or enter. Use the up and down arrow keys to pick a place in the ranked list, then space or enter to drop it, or escape to cancel.",
        },
      }}
      onDragStart={({ active }) => setActiveId(String(active.id))}
      onDragCancel={() => setActiveId(null)}
      onDragEnd={onDragEnd}
    >
      <section className="grid gap-2">
        <SortableContext id={RANKED} items={rankedIds} strategy={verticalListSortingStrategy}>
          <ol className="grid gap-1">
            {ranked.map((r, i) => (
              <Row key={r.id} record={r} position={i + 1} fields={shown} />
            ))}
          </ol>
        </SortableContext>
        <RankedEnd empty={ranked.length === 0} />
      </section>

      {unranked.length > 0 && (
        <section className="mt-6 grid gap-2">
          <h3 className="text-muted-foreground text-sm font-medium">
            Unranked <span className="tabular-nums">({unranked.length})</span>
          </h3>
          <SortableContext
            id={UNRANKED}
            items={unranked.map((r) => r.id)}
            strategy={verticalListSortingStrategy}
          >
            <ul className="grid gap-1">
              {unranked.map((r) => (
                <Row key={r.id} record={r} fields={shown} />
              ))}
            </ul>
          </SortableContext>
        </section>
      )}

      <DragOverlay>
        {active ? (
          <RowBody
            record={active}
            position={activeIndex >= 0 ? activeIndex + 1 : undefined}
            fields={shown}
            lifted
          />
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

function RankedEnd({ empty }: { empty: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: RANKED_END });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "text-muted-foreground border border-dashed py-3 text-center text-xs transition-colors",
        isOver && "border-foreground/50 bg-muted text-foreground",
      )}
    >
      {empty ? "Drag records here to rank them" : "Drop here to put it last"}
    </div>
  );
}

function Row({
  record,
  position,
  fields,
}: {
  record: RecordItem;
  position?: number;
  fields: FieldDef[];
}) {
  const open = useOpenRecord();
  const {
    setNodeRef,
    setActivatorNodeRef,
    listeners,
    attributes,
    transform,
    transition,
    isDragging,
    isOver,
  } = useSortable({ id: record.id });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...pointerListeners(listeners)}
      onClick={() => open(record)}
      className={cn(
        "cursor-pointer list-none",
        isDragging && "opacity-40",
        isOver && !isDragging && "ring-foreground/40 ring-1",
      )}
    >
      <RowBody
        record={record}
        position={position}
        fields={fields}
        handle={
          <button
            ref={setActivatorNodeRef}
            type="button"
            {...attributes}
            onKeyDown={keyboardListener(listeners)}
            onClick={(e) => e.stopPropagation()}
            aria-label={`Move ${record.title || "Untitled"}`}
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring shrink-0 cursor-grab outline-none focus-visible:ring-2"
          >
            <GripVertical className="size-4" />
          </button>
        }
      />
    </li>
  );
}

function RowBody({
  record,
  position,
  fields,
  handle,
  lifted,
}: {
  record: RecordItem;
  position?: number;
  fields: FieldDef[];
  handle?: React.ReactNode;
  lifted?: boolean;
}) {
  return (
    <div
      className={cn(
        "bg-card flex items-center gap-3 border px-2 py-2",
        lifted ? "cursor-grabbing shadow-lg" : "hover:border-foreground/30",
      )}
    >
      {handle ?? <GripVertical className="text-muted-foreground size-4 shrink-0" />}
      <span className="text-muted-foreground w-8 shrink-0 text-right text-sm tabular-nums">
        {position ?? "–"}
      </span>
      <RecordTitleLink record={record} className="min-w-0 flex-1 truncate" />
      <RecordFieldInline record={record} fields={fields} />
    </div>
  );
}
