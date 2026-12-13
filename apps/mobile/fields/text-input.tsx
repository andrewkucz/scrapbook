import { HStack, Image, LabeledContent, Link, TextField, useNativeState } from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  autocorrectionDisabled,
  disabled,
  frame,
  opacity,
  keyboardType,
  multilineTextAlignment,
  textInputAutocapitalization,
} from "@expo/ui/swift-ui/modifiers";
import type { FieldDef } from "@scrapbook/fields/defs";

import { FieldLabel, asText } from "./label";

type Keyboard = "default" | "url" | "numbers-and-punctuation";

/** A labelled single-line text field; the shared base for text, url, number and image. */
export function TextInputRow({
  field,
  value,
  onChangeText,
  keyboard = "default",
  maxLength,
  placeholder,
  trailing,
}: {
  field: FieldDef;
  value: unknown;
  onChangeText: (text: string) => void;
  keyboard?: Keyboard;
  maxLength?: number;
  placeholder?: string;
  trailing?: React.ReactNode;
}) {
  const text = useNativeState(asText(value));
  const plain = keyboard !== "default";
  return (
    <LabeledContent label={<FieldLabel field={field} />}>
      <HStack spacing={6}>
        <TextField
          text={text}
          maxLength={maxLength}
          placeholder={placeholder ?? (field.required ? "Required" : "")}
          onTextChange={onChangeText}
          modifiers={[
            // Fill the row so an empty field is still easy to tap.
            frame({ minWidth: 60, maxWidth: 10000, alignment: "trailing" }),
            multilineTextAlignment("trailing"),
            keyboardType(keyboard),
            ...(plain ? [textInputAutocapitalization("never"), autocorrectionDisabled()] : []),
          ]}
        />
        {trailing}
      </HStack>
    </LabeledContent>
  );
}

/**
 * A small "open" link after a URL that looks openable. Always rendered (just invisible when
 * there's nothing to open): adding a view next to a focused TextField rebuilds the field
 * and drops the keystrokes in flight.
 */
export function OpenLink({ url }: { url: string | undefined }) {
  const ok = Boolean(url && /^https?:\/\/\S+$/i.test(url));
  return (
    <Link
      destination={ok && url ? url : "about:blank"}
      modifiers={[opacity(ok ? 1 : 0), disabled(!ok), accessibilityHidden(!ok)]}
    >
      <Image systemName="arrow.up.right.square" />
    </Link>
  );
}
