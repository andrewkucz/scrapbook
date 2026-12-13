import type { RecordItem, RecordRef } from "@scrapbook/contract";
import type { FieldDef, FieldDefOfKind, FieldKindName } from "@scrapbook/fields/defs";
import type { ComponentType } from "react";

export type WidgetProps<K extends FieldKindName = FieldKindName> = {
  /** DOM id for the input, so labels can point at it. */
  id: string;
  field: FieldDefOfKind<K>;
  /** Whatever the record holds; invalid records may hold the wrong shape. */
  value: unknown;
  onChange: (value: unknown) => void;
  invalid?: boolean;
  /** Linked records (relation fields), for showing titles. */
  refs?: RecordRef[];
};

export type CellProps<K extends FieldKindName = FieldKindName> = {
  field: FieldDefOfKind<K>;
  value: unknown;
  record: RecordItem;
};

export type OptionsEditorProps<K extends FieldKindName = FieldKindName> = {
  field: FieldDefOfKind<K>;
  onChange: (options: FieldDefOfKind<K>["options"]) => void;
  /** The field as last saved, if it exists (e.g. to keep saved choice keys stable). */
  original?: FieldDef;
};

/** Everything the web UI knows about one field kind. */
export type FieldKindUi<K extends FieldKindName = FieldKindName> = {
  defaultOptions: () => FieldDefOfKind<K>["options"];
  Widget: ComponentType<WidgetProps<K>>;
  Cell: ComponentType<CellProps<K>>;
  /** Kind-specific options in the field editor. */
  OptionsEditor?: ComponentType<OptionsEditorProps<K>>;
  /** Whether the server can sort records by this field. */
  sortable: boolean;
};
