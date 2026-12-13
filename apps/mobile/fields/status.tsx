import { ChoicePicker } from "./choice-picker";
import type { WidgetProps } from "./types";

/** Status choices are an ordered lifecycle, so they're listed exactly in their stored order. */
export function StatusWidget({ field, value, onChange }: WidgetProps<"status">) {
  return (
    <ChoicePicker field={field} choices={field.options.choices} value={value} onChange={onChange} />
  );
}
