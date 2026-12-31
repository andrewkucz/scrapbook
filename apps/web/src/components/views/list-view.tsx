import type { RecordItem, TypeDef } from "@scrapbook/contract";
import { type FieldDef, isPlainList, itemFieldOf, itemText } from "@scrapbook/fields/defs";
import type { ViewConfig } from "@scrapbook/fields/views";
import {
  type Announcements,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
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
import { Button, buttonVariants } from "@scrapbook/ui/components/button";
import { cn } from "@scrapbook/ui/lib/utils";
import type { QueryKey } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, CircleAlert, GripVertical, Plus, X } from "lucide-react";
import { type ComponentProps, type KeyboardEvent, useId, useRef, useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { afterForDrop, hasMoreThanText, splitItems } from "@/lib/lists";
import { cardFields } from "@/lib/views";

import { RecordFieldInline } from "./record-card";
import { useItemWrites } from "./use-item-writes";

/** Marks the text boxes the arrow keys move between. */
const ITEM_TEXT = "data-item-text";

/** Focuses the text box before or after `from` in the same list, with the caret at its end. */
function focusNeighbour(from: HTMLElement, step: 1 | -1): boolean {
  const boxes = [
    ...(from.closest("[data-item-list]")?.querySelectorAll<HTMLTextAreaElement>(`[${ITEM_TEXT}]`) ??
      []),
  ];
  const target = boxes[boxes.indexOf(from as HTMLTextAreaElement) + step];
  target?.focus();
  target?.setSelectionRange(target.value.length, target.value.length);
  return !!target;
}

/** Up and down leave a text box that fits on one line; in a wrapped one they move the caret. */
function arrowStep(e: KeyboardEvent<HTMLTextAreaElement>): 1 | -1 | null {
  if (e.altKey || e.shiftKey || e.metaKey || e.ctrlKey) return null;
  const step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : null;
  const box = e.currentTarget;
  const oneLine = box.scrollHeight < 2 * Number.parseFloat(getComputedStyle(box).lineHeight);
  return oneLine ? step : null;
}

/** Enter as "done with this line", not as part of picking a word in an input method. */
const isEnter = (e: KeyboardEvent) =>
  e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing;

/** The box's text if `pasted` replaced its selection. */
function withPaste(box: HTMLTextAreaElement, pasted: string): string {
  return box.value.slice(0, box.selectionStart) + pasted + box.value.slice(box.selectionEnd);
}

/**
 * Records as an editable list (ADR 0043): one line of text each, the type's display field.
 * Enter adds an item below, pasting lines adds one per line, clearing one deletes it. In the
 * manual order, items can also be dragged (or moved with Alt and the arrow keys).
 */
export function ListView({
  type,
  records,
  config,
  queryKey,
  lastPage,
}: {
  type: TypeDef;
  records: RecordItem[];
  config: ViewConfig;
  queryKey: QueryKey;
  /** Whether the list ends here; new items go to its end. */
  lastPage: boolean;
}) {
  const field = itemFieldOf(type.fields, type.settings);
  const plain = isPlainList(type);
  const shown = cardFields(type, config, 2).slice(0, 2);
  const manual = config.sort?.field === "_position" && config.sort.dir === "asc";
  const writes = useItemWrites(queryKey, type, field);
  /**
   * The item an empty line is open under. After adding from it that's the new item, and
   * `until` it shows up in `records`, the one before.
   */
  const [adding, setAdding] = useState<{ after: string; until?: string } | null>(null);
  const [deleting, setDeleting] = useState<RecordItem | null>(null);
  const endRef = useRef<HTMLTextAreaElement>(null);

  const ids = records.map((r) => r.id);
  const textOf = (id: string | number) => {
    const record = records.find((r) => r.id === id);
    return (record && itemText(record, field)) || "empty item";
  };

  const dndId = useId();
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const place = (id: string | number) => `position ${ids.indexOf(String(id)) + 1}`;
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${textOf(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over ? `${textOf(active.id)} is over ${place(over.id)}.` : undefined,
    onDragEnd: ({ active, over }) =>
      over ? `${textOf(active.id)} dropped at ${place(over.id)}.` : undefined,
    onDragCancel: ({ active }) => `Moving ${textOf(active.id)} was cancelled.`,
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const id = String(active.id);
    writes.move(id, afterForDrop(ids, id, String(over.id)));
  };

  const removeNow = (record: RecordItem) => {
    const text = itemText(record, field);
    const before = manual ? (ids[ids.indexOf(record.id) - 1] ?? null) : undefined;
    writes.remove(record.id);
    if (!text) return;
    toast(`Deleted “${text.length > 60 ? `${text.slice(0, 60)}…` : text}”`, {
      action: { label: "Undo", onClick: () => writes.add([text], before) },
    });
  };
  /** Text alone can be put back; anything more is worth asking about. */
  const remove = (record: RecordItem) =>
    hasMoreThanText(record, field) ? setDeleting(record) : removeNow(record);

  const isItem = (id: string | undefined) => (r: RecordItem) =>
    id !== undefined && writes.keyOf(r.id) === writes.keyOf(id);
  const openUnder =
    adding && (records.find(isItem(adding.after)) ?? records.find(isItem(adding.until)));

  const rows = records.flatMap((record, i) => {
    const row = (
      <Item
        key={writes.keyOf(record.id)}
        record={record}
        field={field}
        shown={shown}
        canMove={manual}
        canOpen={!plain || !record.valid}
        onText={(text) => writes.setText(record, text)}
        onEnter={() => (manual ? setAdding({ after: record.id }) : endRef.current?.focus())}
        onAddBelow={(texts) => writes.add(texts, manual ? record.id : undefined)}
        onRemove={() => remove(record)}
        onMove={(step) => {
          if (!manual || !ids[i + step]) return;
          writes.move(record.id, afterForDrop(ids, record.id, ids[i + step]!));
        }}
      />
    );
    if (record !== openUnder) return [row];
    // Beside the items rather than inside one: it keeps its focus as it moves down.
    return [
      row,
      <NewItem
        key="adding"
        autoFocus
        onAdd={(texts) => {
          // Not after `record`: typing fast, the item added just before may not show yet.
          const last = writes.add(texts, adding!.after);
          if (last) setAdding({ after: last, until: record.id });
        }}
        onClose={() => setAdding(null)}
      />,
    ];
  });

  return (
    <div data-item-list className="grid gap-2">
      {!field && (
        <p className="text-muted-foreground text-sm">
          The display field can't be typed, so this list is read-only.{" "}
          <Link to="/types/$typeId/edit" params={{ typeId: type.id }} className="underline">
            Pick another one
          </Link>
        </p>
      )}
      <DndContext
        id={dndId}
        sensors={sensors}
        collisionDetection={closestCenter}
        accessibility={{ announcements }}
        onDragEnd={onDragEnd}
      >
        <SortableContext items={ids} strategy={verticalListSortingStrategy} disabled={!manual}>
          <ul className="grid">
            {rows}
            {field && (lastPage || !manual) && (
              <NewItem
                key="end"
                ref={endRef}
                placeholder={records.length ? "Add an item" : "Type the first item, or paste lines"}
                onAdd={(texts) => writes.add(texts)}
              />
            )}
          </ul>
        </SortableContext>
      </DndContext>
      {!field && records.length === 0 && (
        <p className="text-muted-foreground text-sm">Nothing here yet.</p>
      )}
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete “${deleting ? itemText(deleting, field) || "Untitled" : ""}”?`}
        confirmLabel="Delete"
        destructive
        onConfirm={() => {
          if (deleting) writes.remove(deleting.id);
          setDeleting(null);
        }}
      >
        It has more than its text; its other fields go too.
      </ConfirmDialog>
    </div>
  );
}

/** A text box that looks like plain text and grows with what's in it. */
function ItemTextBox({ className, ...props }: ComponentProps<"textarea">) {
  return (
    <textarea
      rows={1}
      {...{ [ITEM_TEXT]: "" }}
      className={cn(
        "placeholder:text-muted-foreground field-sizing-content block w-full min-w-0 flex-1 resize-none bg-transparent py-1 text-base leading-6 outline-none md:text-sm md:leading-6",
        className,
      )}
      {...props}
    />
  );
}

const ROW = "group/item flex items-start gap-2 focus-within:bg-muted/40 hover:bg-muted/40 pr-1";
/** Row controls: always there on touch, otherwise on hover or keyboard focus. */
const QUIET = "pointer-fine:not-group-hover/item:not-group-focus-within/item:opacity-0";

function Item({
  record,
  field,
  shown,
  canMove,
  canOpen,
  onText,
  onEnter,
  onAddBelow,
  onRemove,
  onMove,
}: {
  record: RecordItem;
  field: FieldDef | undefined;
  shown: FieldDef[];
  canMove: boolean;
  canOpen: boolean;
  onText: (text: string) => void;
  onEnter: () => void;
  onAddBelow: (texts: string[]) => void;
  onRemove: () => void;
  onMove: (step: 1 | -1) => void;
}) {
  const text = itemText(record, field);
  const [focused, setFocused] = useState(false);
  /** What's typed, and the saved text it was typed over. */
  const [draft, setDraft] = useState<{ value: string; over: string } | null>(null);
  /** The next blur drops what's typed instead of saving it. */
  const discard = useRef(false);
  // After saving, what's typed stays until the saved text catches up.
  const value = draft && (focused || draft.over === text) ? draft.value : text;
  const label = text || "empty item";

  const {
    setNodeRef,
    setActivatorNodeRef,
    listeners,
    attributes,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: record.id, disabled: !canMove });

  const save = (typed: string) => {
    const next = field?.kind === "longText" ? typed : typed.trim();
    if (next === text || (!next.trim() && !text)) setDraft(null);
    else if (next.trim()) onText(next);
    else {
      setDraft(null);
      onRemove();
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const box = e.currentTarget;
    const step = arrowStep(e);
    if (isEnter(e)) {
      e.preventDefault();
      onEnter();
    } else if (e.key === "Enter" && field?.kind !== "longText") {
      e.preventDefault();
    } else if (e.key === "Escape") {
      discard.current = true;
      box.blur();
    } else if (e.key === "Backspace" && box.value === "") {
      e.preventDefault();
      discard.current = true;
      if (!focusNeighbour(box, -1) && !focusNeighbour(box, 1)) box.blur();
      onRemove();
    } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      onMove(e.key === "ArrowUp" ? -1 : 1);
    } else if (step && focusNeighbour(box, step)) {
      e.preventDefault();
    }
  };

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(ROW, isDragging && "bg-background relative z-10 shadow-lg")}
    >
      {canMove ? (
        <button
          ref={setActivatorNodeRef}
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`Move ${label}`}
          className={cn(
            "text-muted-foreground hover:text-foreground focus-visible:ring-ring flex h-8 w-5 shrink-0 cursor-grab touch-none items-center justify-center outline-none focus-visible:ring-2",
            QUIET,
          )}
        >
          <GripVertical className="size-4" />
        </button>
      ) : (
        <span className="w-1 shrink-0" />
      )}
      <Bullet />
      <ItemTextBox
        value={value}
        readOnly={!field}
        aria-label="Item"
        placeholder={focused ? "Empty items are deleted" : "Untitled"}
        onFocus={() => {
          discard.current = false;
          if (draft && draft.over !== text) setDraft(null);
          setFocused(true);
        }}
        onChange={(e) => setDraft({ value: e.target.value, over: text })}
        onBlur={(e) => {
          setFocused(false);
          if (discard.current) setDraft(null);
          else save(e.currentTarget.value);
        }}
        onKeyDown={onKeyDown}
        onPaste={(e) => {
          const pasted = e.clipboardData.getData("text/plain");
          if (!field || !/[\r\n]/.test(pasted.trim())) return;
          e.preventDefault();
          const [first, ...rest] = splitItems(withPaste(e.currentTarget, pasted));
          setDraft({ value: first ?? "", over: text });
          onAddBelow(rest);
        }}
      />
      {shown.length > 0 && (
        <span className="flex max-w-1/2 min-w-0 shrink items-center gap-3 self-center">
          <RecordFieldInline record={record} fields={shown} />
        </span>
      )}
      <span className="flex h-8 shrink-0 items-center">
        {canOpen && (
          <Link
            to="/records/$recordId"
            params={{ recordId: record.id }}
            aria-label={record.valid ? `Open ${label}` : `${label} needs fixing`}
            title={record.valid ? "Open" : (record.issues[0]?.message ?? "Needs fixing")}
            className={cn(
              buttonVariants({ variant: "ghost", size: "icon-xs" }),
              record.valid ? QUIET : "text-destructive",
            )}
          >
            {record.valid ? <ArrowUpRight /> : <CircleAlert />}
          </Link>
        )}
        <Button
          variant="ghost"
          size="icon-xs"
          className={QUIET}
          aria-label={`Delete ${label}`}
          title="Delete"
          onClick={onRemove}
        >
          <X />
        </Button>
      </span>
    </li>
  );
}

function Bullet() {
  return (
    <span aria-hidden className="flex h-8 w-3 shrink-0 items-center justify-center">
      <span className="bg-foreground/60 size-1.5 rounded-full" />
    </span>
  );
}

/** An empty line: Enter adds what's typed and stays for the next one. */
function NewItem({
  ref,
  placeholder = "New item",
  autoFocus,
  onAdd,
  onClose,
}: {
  ref?: React.Ref<HTMLTextAreaElement>;
  placeholder?: string;
  autoFocus?: boolean;
  onAdd: (texts: string[]) => void;
  /** For a line that goes away once it's left. */
  onClose?: () => void;
}) {
  const [value, setValue] = useState("");
  const discard = useRef(false);
  const add = (texts: string[]) => {
    setValue("");
    if (texts.length) onAdd(texts);
  };
  return (
    <li className={cn(ROW, "hover:bg-transparent")}>
      <span className={onClose ? "w-5 shrink-0" : "flex h-8 w-5 shrink-0 items-center"} />
      {onClose ? (
        <Bullet />
      ) : (
        <span aria-hidden className="flex h-8 w-3 shrink-0 items-center justify-center">
          <Plus className="text-muted-foreground size-3.5" />
        </span>
      )}
      <ItemTextBox
        ref={ref}
        value={value}
        autoFocus={autoFocus}
        placeholder={placeholder}
        aria-label="New item"
        onFocus={() => {
          discard.current = false;
        }}
        onChange={(e) => setValue(e.target.value)}
        onBlur={(e) => {
          const text = e.currentTarget.value.trim();
          if (discard.current) setValue("");
          else if (text) add([text]);
          onClose?.();
        }}
        onKeyDown={(e) => {
          const box = e.currentTarget;
          const step = arrowStep(e);
          if (isEnter(e)) {
            e.preventDefault();
            if (value.trim()) add([value.trim()]);
            else if (onClose) box.blur();
          } else if (e.key === "Enter") {
            e.preventDefault();
          } else if (e.key === "Escape") {
            discard.current = true;
            box.blur();
          } else if (e.key === "Backspace" && box.value === "") {
            if (focusNeighbour(box, -1)) e.preventDefault();
          } else if (step && focusNeighbour(box, step)) {
            e.preventDefault();
          }
        }}
        onPaste={(e) => {
          const pasted = e.clipboardData.getData("text/plain");
          if (!/[\r\n]/.test(pasted.trim())) return;
          e.preventDefault();
          add(splitItems(withPaste(e.currentTarget, pasted)));
        }}
      />
    </li>
  );
}
