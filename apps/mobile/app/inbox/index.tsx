import {
  Button,
  ContentUnavailableView,
  HStack,
  Host,
  Image,
  List,
  ProgressView,
  Section,
  Spacer,
  Text,
  VStack,
} from "@expo/ui/swift-ui";
import {
  font,
  foregroundStyle,
  frame,
  lineLimit,
  listRowBackground,
  onAppear,
  refreshable,
} from "@expo/ui/swift-ui/modifiers";
import type { InboxItem, Route } from "@scrapbook/contract";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Stack, router } from "expo-router";
import { Alert, View } from "react-native";

import {
  capturedItem,
  enqueueCapture,
  flushCaptures,
  removePendingCapture,
  usePendingCaptures,
  type PendingCapture,
} from "@/lib/capture-queue";
import { errorMessage } from "@/lib/errors";
import {
  INBOX_POLL_MS,
  INBOX_STATUS_COLOR,
  INBOX_STATUS_LABEL,
  agentName,
  inboxTitle,
  proposalLine,
  suggestionLine,
} from "@/lib/inbox";
import { orpc, queryClient } from "@/lib/orpc";
import { relativeTime } from "@/lib/relative-time";

const secondary = foregroundStyle({ type: "hierarchical", style: "secondary" });
const primary = foregroundStyle({ type: "hierarchical", style: "primary" });
const subheadline = font({ textStyle: "subheadline" });

const PAGE_SIZE = 50;

/** Open inbox items (new, triage, failed), plus captures still waiting to upload. */
export default function InboxScreen() {
  const pending = usePendingCaptures();
  const routes = useQuery(orpc.routes.list.queryOptions());
  const routeById = new Map<string, Route>((routes.data ?? []).map((r) => [r.id, r]));

  const infinite = {
    input: (offset: number) => ({ status: "open" as const, limit: PAGE_SIZE, offset }),
    initialPageParam: 0,
  };
  const inbox = useInfiniteQuery({
    ...orpc.inbox.list.infiniteOptions({
      ...infinite,
      getNextPageParam: (last, _all, offset) => {
        const next = offset + last.items.length;
        return last.items.length > 0 && next < last.total ? next : undefined;
      },
    }),
    placeholderData: keepPreviousData,
    // Keep polling while anything is still being processed.
    refetchInterval: (query) =>
      query.state.data?.pages.some((p) => p.items.some((i) => i.status === "new"))
        ? INBOX_POLL_MS
        : false,
  });

  const seen = new Set<string>();
  const items: InboxItem[] = [];
  for (const page of inbox.data?.pages ?? []) {
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
  }
  const pageCount = inbox.data?.pages.length ?? 0;

  async function refresh() {
    await flushCaptures();
    await queryClient.invalidateQueries({ queryKey: orpc.inbox.key() });
    await queryClient.invalidateQueries({ queryKey: orpc.routes.key() });
  }

  function loadMore() {
    if (inbox.hasNextPage && !inbox.isFetchingNextPage && !inbox.isFetchNextPageError) {
      void inbox.fetchNextPage();
    }
  }

  function add() {
    Alert.prompt("Add to inbox", "Paste a link or some text.", (value) => {
      const trimmed = value.trim();
      if (!trimmed) return;
      const isUrl = /^https?:\/\/\S+$/i.test(trimmed);
      const id = enqueueCapture({
        url: isUrl ? trimmed : null,
        text: isUrl ? null : trimmed,
        source: { kind: "paste", platform: "ios" },
      });
      if (!id) return;
      void flushCaptures().then(() => {
        void queryClient.invalidateQueries({ queryKey: orpc.inbox.key() });
        const item = capturedItem(id);
        if (item) router.push({ pathname: "/inbox/[id]", params: { id: item.id } });
      });
    });
  }

  function retryPending(p: PendingCapture) {
    Alert.alert("Waiting to upload", p.lastError ?? "Not sent yet.", [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => removePendingCapture(p.id) },
      { text: "Retry", onPress: () => void refresh() },
    ]);
  }

  function pendingRow(p: PendingCapture) {
    return (
      <Button onPress={() => retryPending(p)} modifiers={[primary]}>
        <HStack spacing={10}>
          <Image systemName="icloud.and.arrow.up" color="gray" size={17} />
          <VStack alignment="leading" spacing={2}>
            <Text modifiers={[lineLimit(1)]}>{p.url ?? p.text ?? ""}</Text>
            <Text modifiers={[secondary, subheadline, lineLimit(1)]}>
              {p.lastError
                ? `Waiting to upload · ${p.lastError}`
                : `Waiting to upload · ${relativeTime(p.createdAt)}`}
            </Text>
          </VStack>
          <Spacer />
        </HStack>
      </Button>
    );
  }

  function itemRow(item: InboxItem) {
    // Agent proposals have no routes: only accept or dismiss, on the item's screen.
    const agent = agentName(item);
    const suggestion = item.proposal ? proposalLine(item) : suggestionLine(item, routeById);
    const status = item.status === "failed" && item.error ? `Failed: ${item.error}` : null;
    return (
      <Button
        onPress={() => router.push({ pathname: "/inbox/[id]", params: { id: item.id } })}
        modifiers={[primary]}
      >
        <HStack spacing={10}>
          <VStack alignment="leading" spacing={2}>
            <Text modifiers={[lineLimit(1)]}>{inboxTitle(item)}</Text>
            <Text modifiers={[secondary, subheadline, lineLimit(1)]}>
              {[
                agent ? `Agent: ${agent}` : item.title ? item.host : null,
                relativeTime(item.createdAt),
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
            {suggestion || status ? (
              <Text
                modifiers={[status ? foregroundStyle("red") : secondary, subheadline, lineLimit(1)]}
              >
                {status ?? suggestion ?? ""}
              </Text>
            ) : null}
          </VStack>
          <Spacer />
          {item.status === "new" ? (
            <ProgressView />
          ) : (
            <Text modifiers={[foregroundStyle(INBOX_STATUS_COLOR[item.status]), subheadline]}>
              {INBOX_STATUS_LABEL[item.status]}
            </Text>
          )}
        </HStack>
      </Button>
    );
  }

  function footerRow() {
    if (!inbox.hasNextPage) return null;
    if (inbox.isFetchNextPageError) {
      return (
        <Button
          label="Couldn't load more. Retry"
          systemImage="arrow.clockwise"
          onPress={() => void inbox.fetchNextPage()}
        />
      );
    }
    return (
      <HStack key={`more-${pageCount}`} modifiers={[onAppear(loadMore)]}>
        <Spacer />
        <ProgressView modifiers={[frame({ height: 28 })]} />
        <Spacer />
      </HStack>
    );
  }

  const empty = inbox.isSuccess && items.length === 0 && pending.length === 0;

  return (
    <>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button icon="plus" accessibilityLabel="Add to inbox" onPress={add} />
      </Stack.Toolbar>
      <View className="flex-1">
        <Host style={{ flex: 1 }}>
          {empty ? (
            // Inside a list so pull to refresh still works.
            <List modifiers={[refreshable(refresh)]}>
              <Section>
                <ContentUnavailableView
                  title="Inbox zero"
                  systemImage="tray"
                  description="Share a link to scrapbook, or tap + to paste one."
                  modifiers={[listRowBackground("clear")]}
                />
              </Section>
            </List>
          ) : (
            <List modifiers={[refreshable(refresh)]}>
              {pending.length ? (
                <Section title="Waiting to upload">
                  <List.ForEach
                    data={pending}
                    keyExtractor={(p) => p.id}
                    onDelete={(indices) => {
                      for (const i of indices) {
                        const p = pending[i];
                        if (p) removePendingCapture(p.id);
                      }
                    }}
                  >
                    {({ item }) => pendingRow(item)}
                  </List.ForEach>
                </Section>
              ) : null}
              <Section title={pending.length ? "Inbox" : undefined}>
                {inbox.error && !inbox.data ? (
                  <VStack alignment="leading" spacing={6}>
                    <Text modifiers={[foregroundStyle("red")]}>
                      {`Couldn't load the inbox: ${errorMessage(inbox.error)}`}
                    </Text>
                    <Button
                      label="Try again"
                      systemImage="arrow.clockwise"
                      onPress={() => void inbox.refetch()}
                    />
                  </VStack>
                ) : (
                  <List.ForEach data={items} keyExtractor={(i) => i.id}>
                    {({ item }) => itemRow(item)}
                  </List.ForEach>
                )}
                {footerRow()}
              </Section>
            </List>
          )}
        </Host>
      </View>
    </>
  );
}
