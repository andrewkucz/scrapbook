import { HStack, LabeledContent, Text, TextField, useNativeState } from "@expo/ui/swift-ui";
import {
  autocorrectionDisabled,
  foregroundStyle,
  frame,
  multilineTextAlignment,
  textInputAutocapitalization,
} from "@expo/ui/swift-ui/modifiers";
import { externalRefUrl } from "@scrapbook/fields/defs";

import { FieldLabel, asText } from "./label";
import { OpenLink } from "./text-input";
import type { WidgetProps } from "./types";

const plain = [textInputAutocapitalization("never"), autocorrectionDisabled()];

function readRef(value: unknown): { provider: string; id: string } {
  if (value && typeof value === "object") {
    const v = value as Record<string, unknown>;
    return {
      provider: typeof v.provider === "string" ? v.provider : "",
      id: asText(v.id),
    };
  }
  return { provider: "", id: typeof value === "string" ? value : "" };
}

/** Provider + id. The provider is fixed when the field names one. */
export function ExternalRefWidget({ field, value, onChange }: WidgetProps<"externalRef">) {
  const fixed = field.options.provider;
  const ref = readRef(value);
  const provider = useNativeState(fixed ?? ref.provider);
  const id = useNativeState(ref.id);

  function update(next: { provider: string; id: string }) {
    const p = (fixed ?? next.provider).trim();
    const i = next.id.trim();
    if (!i && !p) return onChange(null);
    const url = i ? externalRefUrl(field, i) : undefined;
    onChange(url ? { provider: p, id: i, url } : { provider: p, id: i });
  }

  const link = ref.id ? externalRefUrl(field, ref.id) : undefined;

  return (
    <LabeledContent label={<FieldLabel field={field} />}>
      <HStack spacing={6}>
        {fixed ? (
          <Text modifiers={[foregroundStyle({ type: "hierarchical", style: "secondary" })]}>
            {fixed}
          </Text>
        ) : (
          <TextField
            text={provider}
            placeholder="provider"
            onTextChange={(p) => update({ provider: p, id: ref.id })}
            modifiers={[...plain, frame({ maxWidth: 110 })]}
          />
        )}
        <TextField
          text={id}
          placeholder={field.required ? "ID (required)" : "ID"}
          onTextChange={(i) => update({ provider: ref.provider, id: i })}
          modifiers={[
            ...plain,
            frame({ minWidth: 60, maxWidth: 10000, alignment: "trailing" }),
            multilineTextAlignment("trailing"),
          ]}
        />
        {field.options.urlTemplate ? <OpenLink url={link} /> : null}
      </HStack>
    </LabeledContent>
  );
}
