import { Text } from "@expo/ui/swift-ui";
import { foregroundStyle } from "@expo/ui/swift-ui/modifiers";
import { durationText, parseDuration } from "@scrapbook/fields/duration";
import { useState } from "react";

import { TextInputRow } from "./text-input";
import type { WidgetProps } from "./types";

/** "1h 30m", "1:30" or a number of the field's unit. Other text is kept for the server to flag. */
export function DurationWidget({ field, value, onChange }: WidgetProps<"duration">) {
  const { unit } = field.options;
  // The text field owns its text from here on; reformatting a value mid-typing would fight it.
  const [initial] = useState(() => (typeof value === "number" ? durationText(value, unit) : value));
  return (
    <TextInputRow
      field={field}
      value={initial}
      keyboard="numbers-and-punctuation"
      placeholder={field.required ? "Required" : "1h 30m"}
      onChangeText={(text) => {
        const t = text.trim();
        onChange(t === "" ? null : (parseDuration(t, unit) ?? t));
      }}
      trailing={
        <Text modifiers={[foregroundStyle({ type: "hierarchical", style: "secondary" })]}>
          {typeof value === "number" ? durationText(value, unit) : unit}
        </Text>
      }
    />
  );
}
