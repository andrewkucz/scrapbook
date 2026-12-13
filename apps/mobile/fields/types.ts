import type { FieldDefOfKind, FieldKindName } from "@scrapbook/fields/defs";
import type { ComponentType } from "react";

export interface WidgetProps<K extends FieldKindName = FieldKindName> {
  field: FieldDefOfKind<K>;
  /**
   * The stored value. Usually `FieldValue<K>`, but invalid records can hold anything,
   * so widgets coerce what they can and show the rest as text.
   */
  value: unknown;
  /** Pass `null` to clear. Widgets don't validate: saving is lenient. */
  onChange: (value: unknown) => void;
}

export type WidgetRegistry = { [K in FieldKindName]: ComponentType<WidgetProps<K>> };
