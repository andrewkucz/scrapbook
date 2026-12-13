import type { RecordRef } from "@scrapbook/contract";
import { router } from "expo-router";

/**
 * Hands a relation pick from the form to the picker screen and the result back.
 * Only one pick is open at a time (the picker is a modal), so a module slot is enough.
 */
export interface RelationPick {
  title: string;
  targetTypeId: string;
  multiple: boolean;
  selected: RecordRef[];
  onDone: (refs: RecordRef[]) => void;
}

let pending: RelationPick | null = null;

export function openRelationPicker(pick: RelationPick): void {
  pending = pick;
  router.push("/pick-relation");
}

export function currentRelationPick(): RelationPick | null {
  return pending;
}
