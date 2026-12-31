import type { FieldDef, FieldKindName } from "@scrapbook/fields/defs";
import type { ComponentType } from "react";

import { DateWidget } from "./date";
import { ExternalRefWidget } from "./external-ref";
import { GeoWidget } from "./geo";
import { ImageWidget } from "./image";
import { LongTextWidget } from "./long-text";
import { MultiSelectWidget } from "./multi-select";
import { NumberWidget } from "./number";
import { MoneyWidget } from "./money";
import { DateTimeWidget } from "./datetime";
import { DurationWidget } from "./duration";
import { FileWidget } from "./file";
import { RankWidget } from "./rank";
import { RatingWidget } from "./rating";
import { RelationWidget } from "./relation";
import { SelectWidget } from "./select";
import { StatusWidget } from "./status";
import { TextWidget } from "./text";
import { UrlWidget } from "./url";
import type { WidgetProps, WidgetRegistry } from "./types";

/** One native widget per field kind (ADR 0004: kinds live in code, types are data). */
export const widgets: WidgetRegistry = {
  text: TextWidget,
  longText: LongTextWidget,
  number: NumberWidget,
  money: MoneyWidget,
  datetime: DateTimeWidget,
  duration: DurationWidget,
  file: FileWidget,
  rating: RatingWidget,
  date: DateWidget,
  url: UrlWidget,
  select: SelectWidget,
  multiSelect: MultiSelectWidget,
  status: StatusWidget,
  relation: RelationWidget,
  externalRef: ExternalRefWidget,
  image: ImageWidget,
  geo: GeoWidget,
  rank: RankWidget,
};

/** Renders the widget registered for `field.kind`. */
export function FieldWidget({
  field,
  value,
  onChange,
}: {
  field: FieldDef;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const Widget = widgets[field.kind] as ComponentType<WidgetProps<FieldKindName>>;
  return <Widget field={field} value={value} onChange={onChange} />;
}

export { FieldFormContext } from "./context";
export type { WidgetProps } from "./types";
