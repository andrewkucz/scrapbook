import { cn } from "@scrapbook/ui/lib/utils";
import { Star } from "lucide-react";

import { OptionRow, RawValue } from "../shared";
import { Input } from "@scrapbook/ui/components/input";
import type { FieldKindUi } from "../types";

function Stars({ value, max }: { value: number; max: number }) {
  return (
    <span className="inline-flex" aria-label={`${value} of ${max}`}>
      {Array.from({ length: max }, (_, i) => (
        <Star
          key={i}
          className={cn(
            "size-3.5",
            i < value ? "fill-amber-400 text-amber-400" : "text-muted-foreground/40",
          )}
        />
      ))}
    </span>
  );
}

export const rating: FieldKindUi<"rating"> = {
  defaultOptions: () => ({ max: 5 }),
  sortable: true,
  Widget: ({ id, field, value, onChange }) => {
    const current = typeof value === "number" ? value : 0;
    const max = field.options.max ?? 5;
    return (
      <div id={id} className="flex items-center gap-2" role="radiogroup">
        {Array.from({ length: max }, (_, i) => (
          <button
            key={i}
            type="button"
            role="radio"
            aria-checked={current === i + 1}
            aria-label={`${i + 1} of ${max}`}
            className="p-0.5"
            // Clicking the current rating clears it.
            onClick={() => onChange(current === i + 1 ? null : i + 1)}
          >
            <Star
              className={cn(
                "size-5",
                i < current ? "fill-amber-400 text-amber-400" : "text-muted-foreground/50",
              )}
            />
          </button>
        ))}
        {value != null && typeof value !== "number" && <RawValue value={value} />}
      </div>
    );
  },
  Cell: ({ field, value }) =>
    value == null ? null : typeof value === "number" ? (
      <Stars value={value} max={field.options.max ?? 5} />
    ) : (
      <RawValue value={value} />
    ),
  OptionsEditor: ({ field, onChange }) => (
    <OptionRow label="Maximum (1–10)">
      <Input
        type="number"
        min={1}
        max={10}
        className="max-w-24"
        value={field.options.max ?? 5}
        onChange={(e) => onChange({ max: Math.min(10, Math.max(1, Number(e.target.value) || 5)) })}
      />
    </OptionRow>
  ),
};
