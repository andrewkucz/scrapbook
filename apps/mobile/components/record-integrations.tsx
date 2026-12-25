import {
  Button,
  HStack,
  Image,
  Label,
  ProgressView,
  Section,
  Spacer,
  Text,
  VStack,
} from "@expo/ui/swift-ui";
import { font, foregroundStyle, lineLimit } from "@expo/ui/swift-ui/modifiers";
import type { Destination, RecordItem, Run, RunStatus } from "@scrapbook/contract";
import { useQuery } from "@tanstack/react-query";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useRef, useState } from "react";
import { Alert } from "react-native";

import { errorMessage } from "@/lib/errors";
import { client, orpc, queryClient } from "@/lib/orpc";
import { relativeTime } from "@/lib/relative-time";

const secondary = foregroundStyle({ type: "hierarchical", style: "secondary" });
const primary = foregroundStyle({ type: "hierarchical", style: "primary" });
const subheadline = font({ textStyle: "subheadline" });
const footnote = font({ textStyle: "footnote" });

const POLL_MS = 1500;
const POLL_LIMIT_MS = 60 * 1000;
const ACTIVE: ReadonlySet<RunStatus> = new Set(["queued", "running", "retrying"]);

const STATUS_LABEL: Record<RunStatus, string> = {
  queued: "Queued",
  running: "Sending",
  retrying: "Retrying",
  succeeded: "Sent",
  failed: "Failed",
};

const STATUS_COLOR: Record<RunStatus, string> = {
  queued: "gray",
  running: "blue",
  retrying: "orange",
  succeeded: "green",
  failed: "red",
};

export interface SendProgress {
  destinationName: string;
  status: RunStatus;
}

function openUrl(url: string) {
  void WebBrowser.openBrowserAsync(url).catch((e: unknown) =>
    Alert.alert("Couldn't open link", errorMessage(e)),
  );
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Destinations for a record's type, and sending the record to one: queues a run, then polls it
 * until it finishes (or gives up after a minute, leaving it to run in the background). Calls
 * `onSucceeded` after a successful run so the caller can refetch the record's linked items.
 */
export function useSendToDestination(
  record: RecordItem | null,
  onSucceeded: (recordId: string) => void,
) {
  const destinations = useQuery({
    ...orpc.destinations.list.queryOptions({ input: { typeId: record?.typeId ?? undefined } }),
    enabled: Boolean(record?.typeId),
    staleTime: 0,
  });
  const [progress, setProgress] = useState<SendProgress | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function refreshRuns() {
    void queryClient.invalidateQueries({ queryKey: orpc.runs.list.key() });
  }

  async function send(destination: Destination) {
    if (!record || progress) return;
    const recordId = record.id;
    const name = destination.name;
    setProgress({ destinationName: name, status: "queued" });
    try {
      let run: Run = await client.destinations.send({ id: destination.id, recordId });
      refreshRuns();
      const deadline = Date.now() + POLL_LIMIT_MS;
      let lastStatus = run.status;
      while (ACTIVE.has(run.status)) {
        if (!mounted.current) return;
        setProgress({ destinationName: name, status: run.status });
        if (Date.now() >= deadline) {
          Alert.alert(
            "Still sending",
            `${name} is still running in the background. Check Recent sends later.`,
          );
          return;
        }
        await sleep(POLL_MS);
        if (!mounted.current) return;
        run = await client.runs.get({ id: run.id });
        if (run.status !== lastStatus) {
          lastStatus = run.status;
          refreshRuns();
        }
      }
      if (!mounted.current) return;
      refreshRuns();
      if (run.status === "succeeded") {
        onSucceeded(recordId);
        const url = run.ref?.url;
        Alert.alert(
          `Sent to ${name}`,
          undefined,
          url
            ? [
                { text: "Done", style: "cancel" },
                { text: "Open", onPress: () => openUrl(url) },
              ]
            : undefined,
        );
      } else {
        Alert.alert(`Couldn't send to ${name}`, run.error ?? "The send failed.");
      }
    } catch (e) {
      if (mounted.current) Alert.alert(`Couldn't send to ${name}`, errorMessage(e));
      refreshRuns();
    } finally {
      if (mounted.current) setProgress(null);
    }
  }

  return { destinations: destinations.data ?? [], progress, send };
}

/** A banner while a send is in flight. */
export function SendProgressSection({ progress }: { progress: SendProgress | null }) {
  if (!progress) return null;
  const label =
    progress.status === "retrying"
      ? "Retrying…"
      : progress.status === "queued"
        ? "Queued…"
        : "Sending…";
  return (
    <Section>
      <HStack spacing={10}>
        <ProgressView />
        <VStack alignment="leading" spacing={2}>
          <Text>{`Sending to ${progress.destinationName}`}</Text>
          <Text modifiers={[secondary, footnote]}>{label}</Text>
        </VStack>
        <Spacer />
      </HStack>
    </Section>
  );
}

/** Ids this record has elsewhere: from external-id fields and items destinations created. */
export function LinkedItemsSection({ refs }: { refs: RecordItem["externalRefs"] }) {
  if (refs.length === 0) return null;
  return (
    <Section title="Linked items">
      {refs.map((ref) => {
        const content = (
          <HStack spacing={10}>
            <VStack alignment="leading" spacing={2}>
              <Text modifiers={[lineLimit(1)]}>{ref.provider}</Text>
              <Text modifiers={[secondary, subheadline, lineLimit(1)]}>{ref.externalId}</Text>
            </VStack>
            <Spacer />
            {ref.url ? <Image systemName="arrow.up.right.square" /> : null}
          </HStack>
        );
        const key = `${ref.origin}:${ref.provider}:${ref.externalId}`;
        const url = ref.url;
        return url ? (
          <Button key={key} onPress={() => openUrl(url)} modifiers={[primary]}>
            {content}
          </Button>
        ) : (
          <VStack key={key} alignment="leading">
            {content}
          </VStack>
        );
      })}
    </Section>
  );
}

/** The last few runs for this record. Tapping a failed one shows its error. */
export function RecentSendsSection({ recordId }: { recordId: string }) {
  const runs = useQuery({
    ...orpc.runs.list.queryOptions({ input: { recordId, limit: 5 } }),
    staleTime: 0,
  });
  const items = runs.data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <Section title="Recent sends">
      {items.map((run) => {
        const row = (
          <HStack spacing={10}>
            <VStack alignment="leading" spacing={2}>
              <Text modifiers={[lineLimit(1)]}>{run.destinationName ?? run.actionId}</Text>
              <Text modifiers={[secondary, subheadline]}>{relativeTime(run.createdAt)}</Text>
            </VStack>
            <Spacer />
            {run.status === "failed" ? (
              <Label
                title={STATUS_LABEL[run.status]}
                systemImage="exclamationmark.circle"
                modifiers={[foregroundStyle(STATUS_COLOR[run.status]), subheadline]}
              />
            ) : (
              <Text modifiers={[foregroundStyle(STATUS_COLOR[run.status]), subheadline]}>
                {STATUS_LABEL[run.status]}
              </Text>
            )}
          </HStack>
        );
        if (run.status === "failed") {
          return (
            <Button
              key={run.id}
              onPress={() =>
                Alert.alert(
                  `Couldn't send to ${run.destinationName ?? "destination"}`,
                  run.error ?? "The send failed.",
                )
              }
              modifiers={[primary]}
            >
              {row}
            </Button>
          );
        }
        if (run.status === "succeeded" && run.ref?.url) {
          const url = run.ref.url;
          return (
            <Button key={run.id} onPress={() => openUrl(url)} modifiers={[primary]}>
              {row}
            </Button>
          );
        }
        return (
          <VStack key={run.id} alignment="leading">
            {row}
          </VStack>
        );
      })}
    </Section>
  );
}
