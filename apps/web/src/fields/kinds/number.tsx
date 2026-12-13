import { Checkbox } from "@scrapbook/ui/components/checkbox";
import { Input } from "@scrapbook/ui/components/input";
import { Label } from "@scrapbook/ui/components/label";
import { useState } from "react";

import { asString, OptionalNumberInput, OptionRow, RawValue } from "../shared";
import type { FieldKindUi, WidgetProps } from "../types";

function NumberWidget({ id, field, value, onChange, invalid }: WidgetProps<"number">) {
  // Keep the typed text so partial input ("1.", "-") isn't rewritten while typing.
  const [text, setText] = useState(asString(value));
  const { min, max, integer, unit } = field.options;
  return (
    <div className="flex items-center gap-2">
      <Input
        id={id}
        type="number"
        inputMode={integer ? "numeric" : "decimal"}
        step={integer ? 1 : "any"}
        min={min}
        max={max}
        value={text}
        aria-invalid={invalid || undefined}
        className="max-w-48"
        onChange={(e) => {
          setText(e.target.value);
          if (e.target.value === "") return onChange(null);
          const n = Number(e.target.value);
          onChange(Number.isFinite(n) ? n : e.target.value);
        }}
      />
      {unit && <span className="text-muted-foreground text-sm">{unit}</span>}
    </div>
  );
}

export const number: FieldKindUi<"number"> = {
  defaultOptions: () => ({}),
  sortable: true,
  Widget: NumberWidget,
  Cell: ({ field, value }) =>
    value == null ? null : typeof value === "number" ? (
      <span className="tabular-nums">
        {value.toLocaleString()}
        {field.options.unit ? ` ${field.options.unit}` : ""}
      </span>
    ) : (
      <RawValue value={value} />
    ),
  OptionsEditor: ({ field, onChange }) => {
    const o = field.options;
    return (
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <OptionRow label="Min">
          <OptionalNumberInput value={o.min} onChange={(min) => onChange({ ...o, min })} />
        </OptionRow>
        <OptionRow label="Max">
          <OptionalNumberInput value={o.max} onChange={(max) => onChange({ ...o, max })} />
        </OptionRow>
        <OptionRow label="Unit">
          <Input
            value={o.unit ?? ""}
            placeholder="e.g. min"
            onChange={(e) => onChange({ ...o, unit: e.target.value || undefined })}
          />
        </OptionRow>
        <Label className="flex items-center gap-2 self-end pb-2 text-xs">
          <Checkbox
            checked={!!o.integer}
            onCheckedChange={(v) => onChange({ ...o, integer: v || undefined })}
          />
          Whole numbers
        </Label>
      </div>
    );
  },
};
