import { Button, DatePicker, HStack, Image, LabeledContent } from "@expo/ui/swift-ui";
import { accessibilityLabel, buttonStyle, labelsHidden } from "@expo/ui/swift-ui/modifiers";

import { FieldLabel, asText } from "./label";
import type { WidgetProps } from "./types";

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "YYYY-MM-DD" → local midnight. */
export function parseIsoDate(value: unknown): Date | null {
  const m = typeof value === "string" ? ISO_DATE.exec(value) : null;
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

/** Local calendar date → "YYYY-MM-DD" (no UTC shift). */
export function toIsoDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function DateWidget({ field, value, onChange }: WidgetProps<"date">) {
  const date = parseIsoDate(value);
  return (
    <LabeledContent label={<FieldLabel field={field} />}>
      {date ? (
        <HStack spacing={8}>
          <DatePicker
            selection={date}
            displayedComponents={["date"]}
            onDateChange={(d) => onChange(toIsoDate(d))}
            modifiers={[labelsHidden()]}
          />
          <Button
            onPress={() => onChange(null)}
            modifiers={[buttonStyle("borderless"), accessibilityLabel("Clear date")]}
          >
            <Image systemName="xmark.circle.fill" color="gray" size={18} />
          </Button>
        </HStack>
      ) : (
        <Button
          label={value ? `Invalid: ${asText(value)}` : "Add date"}
          onPress={() => onChange(toIsoDate(new Date()))}
          modifiers={[buttonStyle("borderless")]}
        />
      )}
    </LabeledContent>
  );
}
