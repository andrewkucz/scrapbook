import { Button, HStack, Image, LabeledContent, ProgressView } from "@expo/ui/swift-ui";
import { accessibilityLabel, buttonStyle, lineLimit } from "@expo/ui/swift-ui/modifiers";
import { asFileValue } from "@scrapbook/fields/file";
import { useState } from "react";
import { Alert } from "react-native";

import { errorMessage } from "@/lib/errors";
import { pickAndUpload, previewFile } from "@/lib/files";

import { FieldLabel, asText } from "./label";
import type { WidgetProps } from "./types";

/** An uploaded file: pick one to upload it, tap its name to preview it. */
export function FileWidget({ field, value, onChange }: WidgetProps<"file">) {
  const [busy, setBusy] = useState(false);
  const file = asFileValue(value);

  async function run(title: string, action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } catch (e) {
      Alert.alert(title, errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const pick = () =>
    void run("Couldn't upload the file", async () => {
      const uploaded = await pickAndUpload();
      if (uploaded) onChange(uploaded);
    });

  return (
    <LabeledContent label={<FieldLabel field={field} />}>
      {busy ? (
        <ProgressView />
      ) : file ? (
        <HStack spacing={8}>
          <Button
            label={file.name}
            onPress={() => void run("Couldn't open the file", () => previewFile(file))}
            modifiers={[buttonStyle("borderless"), lineLimit(1)]}
          />
          <Button
            onPress={() => onChange(null)}
            modifiers={[buttonStyle("borderless"), accessibilityLabel("Remove file")]}
          >
            <Image systemName="xmark.circle.fill" color="gray" size={18} />
          </Button>
        </HStack>
      ) : (
        <Button
          label={value ? `Invalid: ${asText(value)}` : "Choose file"}
          onPress={pick}
          modifiers={[buttonStyle("borderless")]}
        />
      )}
    </LabeledContent>
  );
}
