import { Button, HStack, Image, Section, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import {
  font,
  foregroundStyle,
  frame,
  lineLimit,
  monospacedDigit,
  textSelection,
} from "@expo/ui/swift-ui/modifiers";
import type { InboxHealth, RenderedTile } from "@scrapbook/contract";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { PlatformColor, type ColorValue } from "react-native";

import { errorMessage } from "@/lib/errors";
import { orpc } from "@/lib/orpc";

const secondary = foregroundStyle({ type: "hierarchical", style: "secondary" });
const primary = foregroundStyle({ type: "hierarchical", style: "primary" });
const subheadline = font({ textStyle: "subheadline" });
const footnote = font({ textStyle: "footnote" });

/** The device's zone, so a tile's `today` is the user's today (ADR 0025). */
function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

const formatCount = (n: number) => n.toLocaleString();

/** "12 total", or "At least 2,000" when the tile stopped scanning. */
function totalLine(tile: RenderedTile): string | null {
  if (tile.total === undefined) return null;
  return tile.truncated
    ? `At least ${formatCount(tile.total)} total`
    : `${formatCount(tile.total)} total`;
}

function ErrorRow({ title, message }: { title: string; message: string }) {
  return (
    <HStack alignment="top" spacing={10}>
      <Image systemName="exclamationmark.triangle.fill" color="orange" size={15} />
      <VStack alignment="leading" spacing={2}>
        <Text>{title}</Text>
        <Text modifiers={[secondary, subheadline, textSelection(true)]}>{message}</Text>
      </VStack>
      <Spacer />
    </HStack>
  );
}

function RecordsTile({ tile }: { tile: RenderedTile }) {
  const records = tile.records ?? [];
  const total = totalLine(tile);
  return (
    <Section title={tile.tile.name} footer={total ? <Text>{total}</Text> : undefined}>
      {records.length ? (
        records.map((r) => (
          <Button key={r.id} onPress={() => router.push(`/record/${r.id}`)} modifiers={[primary]}>
            <HStack spacing={10}>
              <VStack alignment="leading" spacing={2}>
                <Text modifiers={[lineLimit(1)]}>{r.title ?? "Untitled"}</Text>
                {r.line ? (
                  <Text modifiers={[secondary, subheadline, lineLimit(2)]}>{r.line}</Text>
                ) : null}
              </VStack>
              <Spacer />
            </HStack>
          </Button>
        ))
      ) : (
        <Text modifiers={[secondary]}>Nothing here.</Text>
      )}
    </Section>
  );
}

function CountTile({ tile }: { tile: RenderedTile }) {
  const total = tile.total ?? 0;
  return (
    <Section title={tile.tile.name}>
      <HStack alignment="firstTextBaseline" spacing={6}>
        {tile.truncated ? <Text modifiers={[secondary, subheadline]}>At least</Text> : null}
        <Text modifiers={[font({ textStyle: "largeTitle", weight: "bold" }), monospacedDigit()]}>
          {formatCount(total)}
        </Text>
        <Spacer />
      </HStack>
    </Section>
  );
}

function Stat({ value, label, color }: { value: number; label: string; color?: ColorValue }) {
  return (
    <VStack
      alignment="leading"
      spacing={2}
      modifiers={[frame({ maxWidth: Infinity, alignment: "leading" })]}
    >
      <Text
        modifiers={[
          font({ textStyle: "title2", weight: "semibold" }),
          monospacedDigit(),
          ...(value > 0 && color ? [foregroundStyle(color)] : []),
        ]}
      >
        {formatCount(value)}
      </Text>
      <Text modifiers={[secondary, footnote]}>{label}</Text>
    </VStack>
  );
}

function InboxTile({ name, inbox }: { name: string; inbox: InboxHealth }) {
  const window = inbox.days === 1 ? "Last day" : `Last ${inbox.days} days`;
  return (
    <Section
      title={name}
      footer={
        <Text>{`${window}: rule ${formatCount(inbox.byRule)} · model ${formatCount(inbox.byModel)} · hand ${formatCount(inbox.byHand)}`}</Text>
      }
    >
      <Button onPress={() => router.push("/inbox")} modifiers={[primary]}>
        <HStack spacing={12}>
          <Stat value={inbox.untriaged} label="Untriaged" color={PlatformColor("systemBlue")} />
          <Stat value={inbox.pending} label="Pending" />
          <Stat value={inbox.failed} label="Failed" color={PlatformColor("systemRed")} />
          <Image systemName="chevron.right" color="gray" size={13} />
        </HStack>
      </Button>
    </Section>
  );
}

function Tile({ tile }: { tile: RenderedTile }) {
  if (tile.error) {
    return (
      <Section title={tile.tile.name}>
        <ErrorRow title="Couldn't render this tile" message={tile.error} />
      </Section>
    );
  }
  switch (tile.tile.kind) {
    case "records":
      return <RecordsTile tile={tile} />;
    case "count":
      return <CountTile tile={tile} />;
    case "inbox":
      return tile.inbox ? (
        <InboxTile name={tile.tile.name} inbox={tile.inbox} />
      ) : (
        <Section title={tile.tile.name}>
          <ErrorRow title="Couldn't render this tile" message="No inbox data." />
        </Section>
      );
  }
}

/**
 * The workspace's dashboard tiles as list sections (ADR 0025). Tiles are edited on the web;
 * a failing tile shows its error in place and the rest still render.
 */
export function DashboardSections() {
  const dashboard = useQuery(
    orpc.dashboard.render.queryOptions({ input: { timeZone: deviceTimeZone() } }),
  );

  if (!dashboard.data) {
    return (
      <Section title="Dashboard">
        {dashboard.error ? (
          <ErrorRow title="Couldn't load the dashboard" message={errorMessage(dashboard.error)} />
        ) : (
          <Text modifiers={[secondary]}>Loading…</Text>
        )}
      </Section>
    );
  }

  if (!dashboard.data.length) {
    return (
      <Section title="Dashboard">
        <Text modifiers={[secondary]}>No tiles yet. Set up dashboard tiles on the web.</Text>
      </Section>
    );
  }

  return (
    <>
      {dashboard.data.map((t) => (
        <Tile key={t.tile.id} tile={t} />
      ))}
    </>
  );
}
