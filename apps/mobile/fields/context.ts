import type { RecordRef } from "@scrapbook/contract";
import { createContext, useContext } from "react";

/** Form-level state that some widgets need beyond their own value. */
export interface FieldFormContext {
  /** Linked records (with titles) per relation field key. */
  relationRefs: Record<string, RecordRef[]>;
  setRelationRefs: (fieldKey: string, refs: RecordRef[]) => void;
}

export const FieldFormContext = createContext<FieldFormContext>({
  relationRefs: {},
  setRelationRefs: () => {},
});

export function useFieldForm(): FieldFormContext {
  return useContext(FieldFormContext);
}
