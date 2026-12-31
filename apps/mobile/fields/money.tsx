import { Text } from "@expo/ui/swift-ui";
import { foregroundStyle } from "@expo/ui/swift-ui/modifiers";

import { TextInputRow } from "./text-input";
import type { WidgetProps } from "./types";

/** An amount in the field's currency. Text like "1,234.50" is parsed (or flagged) on save. */
export function MoneyWidget({ field, value, onChange }: WidgetProps<"money">) {
  return (
    <TextInputRow
      field={field}
      value={value}
      keyboard="numbers-and-punctuation"
      onChangeText={(text) => {
        const t = text.trim();
        onChange(t === "" ? null : Number.isFinite(Number(t)) ? Number(t) : t);
      }}
      trailing={
        <Text modifiers={[foregroundStyle({ type: "hierarchical", style: "secondary" })]}>
          {field.options.currency}
        </Text>
      }
    />
  );
}
