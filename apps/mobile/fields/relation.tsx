import { Button, HStack, Image, Spacer, Text } from "@expo/ui/swift-ui";
import { foregroundStyle, lineLimit } from "@expo/ui/swift-ui/modifiers";
import type { RecordRef } from "@scrapbook/contract";

import { openRelationPicker } from "@/lib/relation-picker";

import { useFieldForm } from "./context";
import { FieldLabel } from "./label";
import type { WidgetProps } from "./types";

const secondary = foregroundStyle({ type: "hierarchical", style: "secondary" });

/** A row that opens the record picker for the target type. Values are record ids. */
export function RelationWidget({ field, value, onChange }: WidgetProps<"relation">) {
  const { relationRefs, setRelationRefs } = useFieldForm();
  const ids = Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  const known = relationRefs[field.key] ?? [];
  const refs: RecordRef[] = ids.map(
    (id) => known.find((r) => r.id === id) ?? { id, title: null, typeId: null },
  );
  const summary = refs.length ? refs.map((r) => r.title ?? "Untitled").join(", ") : "None";

  return (
    <Button
      onPress={() =>
        openRelationPicker({
          title: field.name,
          targetTypeId: field.options.targetTypeId,
          multiple: field.options.multiple,
          selected: refs,
          onDone: (picked) => {
            setRelationRefs(field.key, picked);
            onChange(picked.length ? picked.map((r) => r.id) : null);
          },
        })
      }
      modifiers={[foregroundStyle({ type: "hierarchical", style: "primary" })]}
    >
      <HStack spacing={8}>
        <FieldLabel field={field} />
        <Spacer />
        <Text modifiers={[secondary, lineLimit(1)]}>{summary}</Text>
        <Image
          systemName="chevron.right"
          size={13}
          modifiers={[foregroundStyle({ type: "hierarchical", style: "tertiary" })]}
        />
      </HStack>
    </Button>
  );
}
