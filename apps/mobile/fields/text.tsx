import { TextInputRow } from "./text-input";
import type { WidgetProps } from "./types";

export function TextWidget({ field, value, onChange }: WidgetProps<"text">) {
  return (
    <TextInputRow
      field={field}
      value={value}
      maxLength={field.options.maxLength}
      onChangeText={(text) => onChange(text === "" ? null : text)}
    />
  );
}
