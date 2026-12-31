/**
 * Field-kind registry for the web UI: one widget, one cell renderer and (where needed) one
 * options editor per kind. Forms, tables and the type editor dispatch through it.
 */
import type { FieldDef, FieldKindName } from "@scrapbook/fields/defs";

import { multiSelect, select, status } from "./kinds/choice-kinds";
import { date } from "./kinds/date";
import { externalRef } from "./kinds/external-ref";
import { geo } from "./kinds/geo";
import { image } from "./kinds/image";
import { longText } from "./kinds/long-text";
import { number } from "./kinds/number";
import { money } from "./kinds/money";
import { datetime } from "./kinds/datetime";
import { duration } from "./kinds/duration";
import { file } from "./kinds/file";
import { rank } from "./kinds/rank";
import { rating } from "./kinds/rating";
import { relation } from "./kinds/relation";
import { text } from "./kinds/text";
import { url } from "./kinds/url";
import type { CellProps, FieldKindUi, OptionsEditorProps, WidgetProps } from "./types";

export const fieldKindUi: { [K in FieldKindName]: FieldKindUi<K> } = {
  text,
  longText,
  number,
  money,
  datetime,
  duration,
  file,
  rating,
  date,
  url,
  select,
  multiSelect,
  status,
  relation,
  externalRef,
  image,
  geo,
  rank,
};

/** Loosely typed lookup: the field's kind picks the matching entry. */
export function uiFor(kind: FieldKindName): FieldKindUi {
  return fieldKindUi[kind] as unknown as FieldKindUi;
}

export function FieldWidget(props: WidgetProps) {
  const { Widget } = uiFor(props.field.kind);
  return <Widget {...props} />;
}

export function FieldCell(props: CellProps) {
  const { Cell } = uiFor(props.field.kind);
  return <Cell {...props} />;
}

export function FieldOptionsEditor(props: OptionsEditorProps) {
  const { OptionsEditor } = uiFor(props.field.kind);
  return OptionsEditor ? <OptionsEditor {...props} /> : null;
}

/** A fresh field of `kind`, keeping what carries over from `from` (name, key, flags, choices). */
export function withKind(from: FieldDef, kind: FieldKindName): FieldDef {
  const options = uiFor(kind).defaultOptions();
  const choices = "choices" in from.options ? from.options.choices : undefined;
  if (choices && "choices" in options) options.choices = choices;
  return { ...from, kind, options } as FieldDef;
}
