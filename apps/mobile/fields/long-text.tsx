import { TextField, VStack, useNativeState } from "@expo/ui/swift-ui";
import { lineLimit } from "@expo/ui/swift-ui/modifiers";

import { FieldLabel, asText } from "./label";
import type { WidgetProps } from "./types";

export function LongTextWidget({ field, value, onChange }: WidgetProps<"longText">) {
  const text = useNativeState(asText(value));
  return (
    <VStack alignment="leading" spacing={6}>
      <FieldLabel field={field} />
      <TextField
        text={text}
        axis="vertical"
        placeholder={field.required ? "Required" : "Notes"}
        onTextChange={(t) => onChange(t === "" ? null : t)}
        modifiers={[lineLimit({ min: 3, max: 12 })]}
      />
    </VStack>
  );
}
