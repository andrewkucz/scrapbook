import {
  DURATION_UNITS,
  type DurationUnit,
  durationText,
  parseDuration,
} from "@scrapbook/fields/duration";
import { Input } from "@scrapbook/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";
import { useState } from "react";

import { asString, OptionRow, RawValue } from "../shared";
import type { FieldKindUi, WidgetProps } from "../types";

function DurationWidget({ id, field, value, onChange, invalid }: WidgetProps<"duration">) {
  const { unit } = field.options;
  const [text, setText] = useState(
    typeof value === "number" ? durationText(value, unit) : asString(value),
  );
  const parsed = text.trim() ? parseDuration(text, unit) : null;
  const bad = !!text.trim() && parsed === null;
  return (
    <div className="grid gap-1">
      <Input
        id={id}
        className="max-w-48"
        placeholder="1h 30m"
        value={text}
        aria-invalid={invalid || bad || undefined}
        onChange={(e) => {
          const t = e.target.value;
          setText(t);
          // Unreadable text is kept as typed so validation flags it rather than losing it.
          onChange(t.trim() ? (parseDuration(t, unit) ?? t) : null);
        }}
      />
      <p className={bad ? "text-destructive text-xs" : "text-muted-foreground text-xs"}>
        {bad
          ? 'Expected something like "1h 30m", "1:30" or a number'
          : parsed !== null
            ? `= ${durationText(parsed, unit)}`
            : `A plain number is in ${unit}`}
      </p>
    </div>
  );
}

export const duration: FieldKindUi<"duration"> = {
  defaultOptions: () => ({ unit: "minutes" }),
  sortable: true,
  Widget: DurationWidget,
  Cell: ({ field, value }) =>
    value == null ? null : typeof value === "number" ? (
      <span className="whitespace-nowrap tabular-nums">
        {durationText(value, field.options.unit)}
      </span>
    ) : (
      <RawValue value={value} />
    ),
  OptionsEditor: ({ field, onChange }) => (
    <OptionRow label="Plain numbers are in">
      <NativeSelect
        aria-label="Unit"
        value={field.options.unit}
        onChange={(e) => onChange({ unit: e.target.value as DurationUnit })}
      >
        {DURATION_UNITS.map((u) => (
          <NativeSelectOption key={u} value={u}>
            {u}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <p className="text-muted-foreground text-xs">
        Values are stored in this unit. Changing it relabels saved values; it doesn't convert them.
      </p>
    </OptionRow>
  ),
};
