import { OpenLink, TextInputRow } from "./text-input";
import type { WidgetProps } from "./types";

export function UrlWidget({ field, value, onChange }: WidgetProps<"url">) {
  return (
    <TextInputRow
      field={field}
      value={value}
      keyboard="url"
      placeholder={field.required ? "Required" : "https://"}
      onChangeText={(text) => onChange(text.trim() === "" ? null : text.trim())}
      trailing={<OpenLink url={typeof value === "string" ? value : undefined} />}
    />
  );
}
