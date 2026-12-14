import { Button, HStack, Image, Section, Spacer, Text } from "@expo/ui/swift-ui";
import { font, foregroundStyle } from "@expo/ui/swift-ui/modifiers";
import type { EnrichmentOutcome } from "@scrapbook/contract";
import { Fragment } from "react";

import { enrichmentNote } from "@/lib/auto-enrichment";

const secondary = foregroundStyle({ type: "hierarchical", style: "secondary" });
const footnote = font({ textStyle: "footnote" });

/**
 * What automatic enrichment did when the record was captured (ADR 0027): one quiet line per
 * enricher. A skip with several matches opens the reviewed Enrich flow via `onPick`.
 */
export function EnrichmentNotes({
  outcomes,
  fields,
  onPick,
}: {
  outcomes: EnrichmentOutcome[] | undefined;
  fields: { key: string; name: string }[];
  /** Undefined when picking isn't possible right now (e.g. unsaved edits, enricher gone). */
  onPick?: (enricherId: string) => void;
}) {
  if (!outcomes?.length) return null;
  return (
    <Section>
      {outcomes.map((o) => {
        const note = enrichmentNote(o, fields);
        const failed = note.tone === "failed";
        const row = (
          <HStack alignment="top" spacing={8}>
            <Image
              systemName={failed ? "exclamationmark.circle" : "wand.and.stars"}
              color={failed ? "red" : "gray"}
              size={13}
            />
            <Text modifiers={[secondary, footnote]}>{note.text}</Text>
            <Spacer />
          </HStack>
        );
        return note.canPick && onPick ? (
          <Button key={o.enricherId} onPress={() => onPick(o.enricherId)}>
            {row}
          </Button>
        ) : (
          <Fragment key={o.enricherId}>{row}</Fragment>
        );
      })}
    </Section>
  );
}
