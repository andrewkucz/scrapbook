import { Button, DatePicker, HStack, Image, LabeledContent } from "@expo/ui/swift-ui";
import { accessibilityLabel, buttonStyle, labelsHidden } from "@expo/ui/swift-ui/modifiers";

import { parseIsoDate } from "./date";
import { FieldLabel, asText } from "./label";
import type { WidgetProps } from "./types";

/** The instant, if the value is a date-time (invalid records can hold anything). */
export function parseInstant(value: unknown): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Local midnight of the day a date or date-time falls on, on this device. */
export function localDay(value: unknown): Date | null {
  const instant = parseInstant(value);
  return instant
    ? new Date(instant.getFullYear(), instant.getMonth(), instant.getDate())
    : parseIsoDate(value);
}

/** A date and time in the device's zone, stored as a UTC instant. */
export function DateTimeWidget({ field, value, onChange }: WidgetProps<"datetime">) {
  const date = parseInstant(value);
  return (
    <LabeledContent label={<FieldLabel field={field} />}>
      {date ? (
        <HStack spacing={8}>
          <DatePicker
            selection={date}
            displayedComponents={["date", "hourAndMinute"]}
            onDateChange={(d) => onChange(new Date(d).toISOString())}
            modifiers={[labelsHidden()]}
          />
          <Button
            onPress={() => onChange(null)}
            modifiers={[buttonStyle("borderless"), accessibilityLabel("Clear date and time")]}
          >
            <Image systemName="xmark.circle.fill" color="gray" size={18} />
          </Button>
        </HStack>
      ) : (
        <Button
          label={value ? `Invalid: ${asText(value)}` : "Add date and time"}
          onPress={() => {
            const now = new Date();
            now.setSeconds(0, 0);
            onChange(now.toISOString());
          }}
          modifiers={[buttonStyle("borderless")]}
        />
      )}
    </LabeledContent>
  );
}
