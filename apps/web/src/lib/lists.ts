/**
 * Pure helpers for the editable list (ADR 0043): reading pasted lines, and the cached list after
 * an add, edit, move or delete.
 */
import type { RecordItem, TypeDef } from "@scrapbook/contract";
import { type FieldDef, isEmptyValue } from "@scrapbook/fields/defs";

type RecordList = { items: RecordItem[]; total: number };

/** Leading list markers in pasted text: `- `, `* `, `• `, `1. `, `2) `, `- [ ] `. */
const MARKER = /^\s*(?:[-*+•‣◦–]\s+|\d{1,3}[.)]\s+)?(?:\[[ xX]?\]\s+)?/;

/** One item per non-blank line, without its list marker. */
export function splitItems(text: string): string[] {
  return text
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(MARKER, "").trim())
    .filter(Boolean);
}

/** Whether a record holds anything besides its list text (deleting it then asks first). */
export function hasMoreThanText(record: RecordItem, field: FieldDef | undefined): boolean {
  return Object.entries(record.data).some(([key, v]) => key !== field?.key && !isEmptyValue(v));
}

/** A record shown while its real one is being created. */
export function draftItem(id: string, type: TypeDef, field: FieldDef, text: string): RecordItem {
  const now = new Date().toISOString();
  return {
    id,
    typeId: type.id,
    title: text,
    data: { [field.key]: text },
    valid: true,
    issues: [],
    relations: {},
    externalRefs: [],
    createdAt: now,
    updatedAt: now,
  };
}

/** Where `after` puts something: first for null, last when it's left out or not in the list. */
function indexAfter(items: RecordItem[], after: string | null | undefined): number {
  if (after === null) return 0;
  const i = items.findIndex((r) => r.id === after);
  return i < 0 ? items.length : i + 1;
}

export function insertItems(
  list: RecordList,
  added: RecordItem[],
  after: string | null | undefined,
): RecordList {
  return {
    items: list.items.toSpliced(indexAfter(list.items, after), 0, ...added),
    total: list.total + added.length,
  };
}

export function moveItem(list: RecordList, id: string, after: string | null): RecordList {
  const item = list.items.find((r) => r.id === id);
  if (!item || after === id) return list;
  const rest = list.items.filter((r) => r.id !== id);
  return { ...list, items: rest.toSpliced(indexAfter(rest, after), 0, item) };
}

export function removeItem(list: RecordList, id: string): RecordList {
  const items = list.items.filter((r) => r.id !== id);
  return { items, total: list.total - (list.items.length - items.length) };
}

export function replaceItem(list: RecordList, id: string, item: RecordItem): RecordList {
  return { ...list, items: list.items.map((r) => (r.id === id ? item : r)) };
}

/** What a dragged item goes after when it's dropped on `overId`; null puts it first. */
export function afterForDrop(ids: string[], id: string, overId: string): string | null {
  const to = ids.indexOf(overId);
  return ids.filter((x) => x !== id)[to - 1] ?? null;
}
