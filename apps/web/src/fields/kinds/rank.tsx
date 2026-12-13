import { Input } from "@scrapbook/ui/components/input";
import { useState } from "react";

import { asString, RawValue } from "../shared";
import type { FieldKindUi, WidgetProps } from "../types";

function RankWidget({ id, value, onChange, invalid }: WidgetProps<"rank">) {
  const [text, setText] = useState(asString(value));
  return (
    <div className="flex items-center gap-2">
      <Input
        id={id}
        type="number"
        inputMode="decimal"
        step="any"
        value={text}
        aria-invalid={invalid || undefined}
        className="max-w-28"
        onChange={(e) => {
          setText(e.target.value);
          if (e.target.value === "") return onChange(null);
          const n = Number(e.target.value);
          onChange(Number.isFinite(n) ? n : e.target.value);
        }}
      />
      <span className="text-muted-foreground text-xs">
        Lower comes first. Ranked views set this when you drag.
      </span>
    </div>
  );
}

export const rank: FieldKindUi<"rank"> = {
  defaultOptions: () => ({}),
  sortable: true,
  Widget: RankWidget,
  Cell: ({ value }) =>
    value == null ? null : typeof value === "number" ? (
      <span className="tabular-nums">#{value.toLocaleString()}</span>
    ) : (
      <RawValue value={value} />
    ),
};
