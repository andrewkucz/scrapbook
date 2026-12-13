import { Text } from "@expo/ui/swift-ui";
import { foregroundStyle } from "@expo/ui/swift-ui/modifiers";

import { TextInputRow } from "./text-input";
import type { WidgetProps } from "./types";

/** Text that doesn't parse is kept as typed; the server flags it rather than us blocking. */
export function parseNumber(text: string): number | string | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed.replace(",", "."));
  return Number.isFinite(n) ? n : trimmed;
}

export function NumberWidget({ field, value, onChange }: WidgetProps<"number">) {
  const { unit } = field.options;
  return (
    <TextInputRow
      field={field}
      value={value}
      keyboard="numbers-and-punctuation"
      onChangeText={(text) => onChange(parseNumber(text))}
      trailing={
        unit ? (
          <Text modifiers={[foregroundStyle({ type: "hierarchical", style: "secondary" })]}>
            {unit}
          </Text>
        ) : null
      }
    />
  );
}
