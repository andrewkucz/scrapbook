import { parseNumber } from "./number";
import { TextInputRow } from "./text-input";
import type { WidgetProps } from "./types";

/** A manual position (1 is first). Ranked views rewrite it by dragging; here it's a number. */
export function RankWidget({ field, value, onChange }: WidgetProps<"rank">) {
  return (
    <TextInputRow
      field={field}
      value={value}
      keyboard="numbers-and-punctuation"
      placeholder={field.required ? "Required" : "Unranked"}
      onChangeText={(text) => onChange(parseNumber(text))}
    />
  );
}

/** The value as a usable rank, if it is one. */
export function rankOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
