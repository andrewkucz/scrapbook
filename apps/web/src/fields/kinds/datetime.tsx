import { formatDateTime, isTimeZone, parseDateTime, toWallClock } from "@scrapbook/fields/datetime";
import { Input } from "@scrapbook/ui/components/input";
import { useId, useState } from "react";

import { browserTimeZone, timeZoneOptions } from "@/lib/digests";
import { useTimeZone } from "@/lib/time-zone";

import { asString, OptionRow, RawValue } from "../shared";
import type { CellProps, FieldKindUi, OptionsEditorProps, WidgetProps } from "../types";

function DateTimeWidget({ id, field, value, onChange, invalid }: WidgetProps<"datetime">) {
  const zone = useTimeZone(field.options.timeZone);
  const text = asString(value);
  const wall = text ? toWallClock(text, zone) : null;
  return (
    <div className="grid gap-1">
      <Input
        id={id}
        type="datetime-local"
        className="max-w-64"
        value={wall ?? ""}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value ? parseDateTime(e.target.value, zone) : null)}
      />
      {text && !wall && <RawValue value={value} />}
    </div>
  );
}

function DateTimeCell({ field, value }: CellProps<"datetime">) {
  const zone = useTimeZone(field.options.timeZone);
  if (value == null) return null;
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    return <RawValue value={value} />;
  }
  return <span className="whitespace-nowrap">{formatDateTime(value, zone)}</span>;
}

/** Commits only zones the runtime knows, so a half-typed one never reaches the field. */
function TimeZoneInput({ field, onChange }: OptionsEditorProps<"datetime">) {
  const list = useId();
  const [text, setText] = useState(field.options.timeZone);
  return (
    <OptionRow label="Time zone">
      <Input
        className="max-w-64"
        list={list}
        value={text}
        aria-invalid={!isTimeZone(text) || undefined}
        onChange={(e) => {
          setText(e.target.value);
          if (isTimeZone(e.target.value)) onChange({ timeZone: e.target.value });
        }}
        onBlur={() => !isTimeZone(text) && setText(field.options.timeZone)}
      />
      <datalist id={list}>
        {timeZoneOptions().map((z) => (
          <option key={z} value={z} />
        ))}
      </datalist>
      <p className="text-muted-foreground text-xs">
        For imported times that don't say their zone. You always see times in your own zone.
      </p>
    </OptionRow>
  );
}

export const datetime: FieldKindUi<"datetime"> = {
  defaultOptions: () => ({ timeZone: browserTimeZone() }),
  sortable: true,
  Widget: DateTimeWidget,
  Cell: DateTimeCell,
  OptionsEditor: TimeZoneInput,
};
