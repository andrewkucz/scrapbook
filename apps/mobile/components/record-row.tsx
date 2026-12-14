import { Button, HStack, Image, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import { font, foregroundStyle, lineLimit, monospacedDigit } from "@expo/ui/swift-ui/modifiers";
import type { RecordItem } from "@scrapbook/contract";
import { router } from "expo-router";

import { ImageThumbnail } from "@/fields/image";

const secondary = foregroundStyle({ type: "hierarchical", style: "secondary" });
const primary = foregroundStyle({ type: "hierarchical", style: "primary" });
const subheadline = font({ textStyle: "subheadline" });

/**
 * One record in a native list: optional leading text (e.g. a rank), a thumbnail, the title, a
 * secondary line and an invalid marker. Tapping opens the record.
 */
export function RecordRow({
  record,
  subtitle,
  thumbnail,
  leading,
}: {
  record: RecordItem;
  subtitle?: string;
  thumbnail?: string;
  leading?: string;
}) {
  return (
    <Button onPress={() => router.push(`/record/${record.id}`)} modifiers={[primary]}>
      <HStack spacing={10}>
        {leading ? <Text modifiers={[secondary, monospacedDigit()]}>{leading}</Text> : null}
        {thumbnail ? <ImageThumbnail key={thumbnail} url={thumbnail} size={40} /> : null}
        <VStack alignment="leading" spacing={2}>
          <Text modifiers={[lineLimit(1)]}>{record.title ?? "Untitled"}</Text>
          {subtitle ? (
            <Text modifiers={[secondary, subheadline, lineLimit(1)]}>{subtitle}</Text>
          ) : null}
        </VStack>
        <Spacer />
        {record.valid ? null : (
          <Image systemName="exclamationmark.triangle.fill" color="orange" size={15} />
        )}
      </HStack>
    </Button>
  );
}
