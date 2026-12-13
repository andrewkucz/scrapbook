import { Picker, Text } from "@expo/ui/swift-ui";
import { tag } from "@expo/ui/swift-ui/modifiers";
import type { Choice, FieldDef } from "@scrapbook/fields/defs";

import { FieldLabel } from "./label";

/** `""` stands for "no value" in the picker; it's sent as `null`. */
const NONE = "";

/** One choice from a list, in the list's order. Shared by select and status. */
export function ChoicePicker({
  field,
  choices,
  value,
  onChange,
}: {
  field: FieldDef;
  choices: Choice[];
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const selected = typeof value === "string" ? value : NONE;
  const unknown = selected !== NONE && !choices.some((c) => c.key === selected);
  return (
    <Picker<string>
      label={<FieldLabel field={field} />}
      selection={selected}
      onSelectionChange={(key) => onChange(key === NONE ? null : key)}
    >
      <Text modifiers={[tag(NONE)]}>None</Text>
      {choices.map((c) => (
        <Text key={c.key} modifiers={[tag(c.key)]}>
          {c.label}
        </Text>
      ))}
      {unknown ? <Text modifiers={[tag(selected)]}>{`${selected} (not a choice)`}</Text> : null}
    </Picker>
  );
}
