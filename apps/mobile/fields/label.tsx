import { HStack, Text } from "@expo/ui/swift-ui";
import { foregroundStyle } from "@expo/ui/swift-ui/modifiers";
import type { FieldDef } from "@scrapbook/fields/defs";

/** The field name, with a red asterisk when the field is required. */
export function FieldLabel({ field }: { field: FieldDef }) {
  if (!field.required) return <Text>{field.name}</Text>;
  return (
    <HStack spacing={2}>
      <Text>{field.name}</Text>
      <Text modifiers={[foregroundStyle("red")]}>*</Text>
    </HStack>
  );
}

/** Shows a value of the wrong shape (e.g. left over from a kind change) as plain text. */
export function asText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}
