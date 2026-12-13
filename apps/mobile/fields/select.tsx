import { ChoicePicker } from "./choice-picker";
import type { WidgetProps } from "./types";

export function SelectWidget({ field, value, onChange }: WidgetProps<"select">) {
  return (
    <ChoicePicker field={field} choices={field.options.choices} value={value} onChange={onChange} />
  );
}
