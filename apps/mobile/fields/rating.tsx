import { HStack, Image, LabeledContent } from "@expo/ui/swift-ui";
import { accessibilityLabel } from "@expo/ui/swift-ui/modifiers";

import { FieldLabel } from "./label";
import type { WidgetProps } from "./types";

/** Tap a star to set the rating; tap the current one again to clear it. */
export function RatingWidget({ field, value, onChange }: WidgetProps<"rating">) {
  const max = field.options.max;
  const current = typeof value === "number" ? value : 0;
  return (
    <LabeledContent label={<FieldLabel field={field} />}>
      <HStack spacing={6}>
        {Array.from({ length: max }, (_, i) => i + 1).map((n) => (
          <Image
            key={n}
            systemName={n <= current ? "star.fill" : "star"}
            color={n <= current ? "orange" : "gray"}
            size={22}
            onPress={() => onChange(n === current ? null : n)}
            modifiers={[accessibilityLabel(`${n} of ${max}`)]}
          />
        ))}
      </HStack>
    </LabeledContent>
  );
}
