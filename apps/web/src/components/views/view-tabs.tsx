import type { View } from "@scrapbook/contract";
import {
  DndContext,
  type DragEndEvent,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { SortableContext, horizontalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Button } from "@scrapbook/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@scrapbook/ui/components/dropdown-menu";
import { cn } from "@scrapbook/ui/lib/utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Pencil,
  Plus,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { useId } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { TABLE_VIEW, moveView } from "@/lib/views";
import { client, orpc } from "@/utils/orpc";

import { pointerListeners } from "./dnd";

const tabClass = (active: boolean) =>
  cn(
    "inline-flex h-9 items-center gap-1.5 border-b-2 px-3 text-sm whitespace-nowrap transition-colors",
    active
      ? "border-foreground text-foreground font-medium"
      : "text-muted-foreground hover:text-foreground border-transparent",
  );

/**
 * The type page's tabs: the list for a type kept as one, the implicit table, then saved views
 * in their order. Drag a tab (or
 * use its menu) to reorder; the active tab's menu edits or deletes it.
 */
export function ViewTabs({
  typeId,
  isList,
  views,
  activeId,
  onAdd,
  onEdit,
  onDelete,
}: {
  typeId: string;
  /** The type opens as a list, so its table is a tab of its own. */
  isList: boolean;
  views: View[];
  /** A view's id, `TABLE_VIEW`, or nothing for the first tab. */
  activeId: string | undefined;
  onAdd: () => void;
  onEdit: (view: View) => void;
  onDelete: (view: View) => void;
}) {
  const queryClient = useQueryClient();
  const listKey = orpc.views.list.queryKey({ input: { typeId } });
  const reorder = useMutation({
    mutationFn: (ids: string[]) => client.views.reorder({ typeId, ids }),
    onMutate: async (ids) => {
      await queryClient.cancelQueries({ queryKey: listKey });
      const previous = queryClient.getQueryData<View[]>(listKey);
      if (previous) {
        const byId = new Map(previous.map((v) => [v.id, v]));
        queryClient.setQueryData<View[]>(
          listKey,
          ids.flatMap((id, position) => {
            const v = byId.get(id);
            return v ? [{ ...v, position }] : [];
          }),
        );
      }
      return { previous };
    },
    onError: (error, _ids, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(listKey, ctx.previous);
      toast.error(errorMessage(error));
    },
    onSuccess: (saved) => queryClient.setQueryData(listKey, saved),
  });

  const dndId = useId();
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } }),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const ids = views.map((v) => v.id);
    const to = ids.indexOf(String(over.id));
    const from = ids.indexOf(String(active.id));
    if (to < 0 || from < 0) return;
    reorder.mutate(moveView(views, String(active.id), to - from));
  };

  return (
    <nav className="flex items-end gap-1 overflow-x-auto border-b" aria-label="Views">
      <Link
        to="/types/$typeId"
        params={{ typeId }}
        search={(s) => ({ ...s, view: undefined, page: undefined })}
        // Only "no view selected" counts as this tab being active.
        activeOptions={{ explicitUndefined: true }}
        className={tabClass(!activeId)}
        aria-current={!activeId ? "page" : undefined}
      >
        {isList ? "List" : "Table"}
      </Link>
      {isList && (
        <Link
          to="/types/$typeId"
          params={{ typeId }}
          search={(s) => ({ ...s, view: TABLE_VIEW, page: undefined })}
          className={tabClass(activeId === TABLE_VIEW)}
          aria-current={activeId === TABLE_VIEW ? "page" : undefined}
        >
          Table
        </Link>
      )}
      <DndContext
        id={dndId}
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={onDragEnd}
      >
        <SortableContext items={views.map((v) => v.id)} strategy={horizontalListSortingStrategy}>
          {views.map((v, i) => (
            <ViewTab
              key={v.id}
              typeId={typeId}
              view={v}
              active={v.id === activeId}
              first={i === 0}
              last={i === views.length - 1}
              onMove={(by) => reorder.mutate(moveView(views, v.id, by))}
              onEdit={() => onEdit(v)}
              onDelete={() => onDelete(v)}
            />
          ))}
        </SortableContext>
      </DndContext>
      <Button variant="ghost" size="sm" className="mb-0.5 ml-1" onClick={onAdd}>
        <Plus /> Add view
      </Button>
    </nav>
  );
}

function ViewTab({
  typeId,
  view,
  active,
  first,
  last,
  onMove,
  onEdit,
  onDelete,
}: {
  typeId: string;
  view: View;
  active: boolean;
  first: boolean;
  last: boolean;
  onMove: (by: number) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({
    id: view.id,
  });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("flex items-center", isDragging && "relative z-10 opacity-70")}
      // Pointer and touch drag the tab; keyboard users reorder from the tab's menu.
      {...pointerListeners(listeners)}
    >
      <Link
        to="/types/$typeId"
        params={{ typeId }}
        search={(s) => ({ ...s, view: view.id, page: undefined })}
        draggable={false}
        className={tabClass(active)}
        aria-current={active ? "page" : undefined}
        title={view.issues.length ? "This view needs fixing" : undefined}
      >
        {view.issues.length > 0 && <TriangleAlert className="text-destructive size-3.5" />}
        {view.name}
      </Link>
      {active && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                className="-ml-2"
                aria-label={`${view.name} options`}
              />
            }
          >
            <ChevronDown />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-44">
            <DropdownMenuItem onClick={onEdit}>
              <Pencil /> Edit view…
            </DropdownMenuItem>
            <DropdownMenuItem disabled={first} onClick={() => onMove(-1)}>
              <ArrowLeft /> Move left
            </DropdownMenuItem>
            <DropdownMenuItem disabled={last} onClick={() => onMove(1)}>
              <ArrowRight /> Move right
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={onDelete}>
              <Trash2 /> Delete view
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
