import { OpenLink, TextInputRow } from "./text-input";
import type { WidgetProps } from "./types";

/** Image fields hold a URL for now. */
export function ImageWidget({ field, value, onChange }: WidgetProps<"image">) {
  return (
    <TextInputRow
      field={field}
      value={value}
      keyboard="url"
      placeholder={field.required ? "Required" : "Image URL"}
      onChangeText={(text) => onChange(text.trim() === "" ? null : text.trim())}
      trailing={<OpenLink url={typeof value === "string" ? value : undefined} />}
    />
  );
}
