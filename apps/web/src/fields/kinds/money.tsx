import { formatMoney } from "@scrapbook/fields/money";
import { Input } from "@scrapbook/ui/components/input";
import { useState } from "react";

import { asString, OptionRow, RawValue } from "../shared";
import type { FieldKindUi, OptionsEditorProps, WidgetProps } from "../types";

function MoneyWidget({ id, field, value, onChange, invalid }: WidgetProps<"money">) {
  // Keep the typed text so partial input ("1.", "-") isn't rewritten while typing.
  const [text, setText] = useState(asString(value));
  return (
    <div className="flex items-center gap-2">
      <Input
        id={id}
        type="text"
        inputMode="decimal"
        placeholder="0.00"
        value={text}
        aria-invalid={invalid || undefined}
        className="max-w-48 tabular-nums"
        onChange={(e) => {
          const t = e.target.value;
          setText(t);
          if (!t.trim()) return onChange(null);
          // Other text ("1,234.50", "€5") goes to the server as typed: it parses or flags it.
          onChange(Number.isFinite(Number(t)) ? Number(t) : t);
        }}
      />
      <span className="text-muted-foreground text-sm">{field.options.currency}</span>
    </div>
  );
}

/** Commits only complete codes, so a half-typed one never reaches the field. */
function CurrencyInput({ field, onChange }: OptionsEditorProps<"money">) {
  const [text, setText] = useState<string>(field.options.currency);
  const valid = /^[A-Z]{3}$/.test(text);
  return (
    <OptionRow label="Currency code">
      <Input
        className="max-w-24 uppercase"
        maxLength={3}
        placeholder="USD"
        value={text}
        aria-invalid={!valid || undefined}
        onChange={(e) => {
          const code = e.target.value.toUpperCase();
          setText(code);
          if (/^[A-Z]{3}$/.test(code)) onChange({ currency: code });
        }}
        onBlur={() => !valid && setText(field.options.currency)}
      />
      <p className="text-muted-foreground text-xs">
        Changing it relabels saved amounts; it doesn't convert them.
      </p>
    </OptionRow>
  );
}

export const money: FieldKindUi<"money"> = {
  defaultOptions: () => ({ currency: "USD" }),
  sortable: true,
  Widget: MoneyWidget,
  Cell: ({ field, value }) =>
    value == null ? null : typeof value === "number" ? (
      <span className="whitespace-nowrap tabular-nums">
        {formatMoney(value, field.options.currency)}
      </span>
    ) : (
      <RawValue value={value} />
    ),
  OptionsEditor: CurrencyInput,
};
