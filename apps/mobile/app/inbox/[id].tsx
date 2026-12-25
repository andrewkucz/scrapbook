import {
  Button,
  ContentUnavailableView,
  Form,
  HStack,
  Host,
  Image,
  LabeledContent,
  ProgressView,
  Section,
  Spacer,
  Text,
  Toggle,
  VStack,
} from "@expo/ui/swift-ui";
import {
  bold,
  disabled,
  font,
  foregroundStyle,
  lineLimit,
  refreshable,
  textSelection,
} from "@expo/ui/swift-ui/modifiers";
import type { InboxItem, Route, Sighting, TriageDecision } from "@scrapbook/contract";
import { useQuery } from "@tanstack/react-query";
import { Stack, router, useLocalSearchParams } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useState } from "react";
import { Alert } from "react-native";

import { ProposalDecideSection, ProposalSections } from "@/components/proposal";
import { errorMessage } from "@/lib/errors";
import {
  INBOX_POLL_MS,
  INBOX_STATUS_COLOR,
  INBOX_STATUS_LABEL,
  inboxItemBusy,
  inboxTitle,
  percent,
  routePath,
} from "@/lib/inbox";
import { client, orpc, queryClient } from "@/lib/orpc";
import { relativeTime } from "@/lib/relative-time";

const secondary = foregroundStyle({ type: "hierarchical", style: "secondary" });
const primary = foregroundStyle({ type: "hierarchical", style: "primary" });
const subheadline = font({ textStyle: "subheadline" });
const footnote = font({ textStyle: "footnote" });

const RUN_LABEL: Record<string, string> = {
  queued: "Queued",
  running: "Sending",
  retrying: "Retrying",
  succeeded: "Sent",
  failed: "Failed",
};

function openUrl(url: string) {
  void WebBrowser.openBrowserAsync(url).catch((e: unknown) =>
    Alert.alert("Couldn't open link", errorMessage(e)),
  );
}

/** One inbox item: what was captured, its signals, and one-tap triage. */
export default function InboxItemScreen() {
  const { id, saved } = useLocalSearchParams<{ id: string; saved?: string }>();
  const itemQuery = useQuery({
    ...orpc.inbox.get.queryOptions({ input: { id } }),
    staleTime: 0,
    refetchInterval: (query) =>
      query.state.data && inboxItemBusy(query.state.data) ? INBOX_POLL_MS : false,
  });
  const routes = useQuery(orpc.routes.list.queryOptions());
  const [remember, setRemember] = useState(false);
  const [deciding, setDeciding] = useState<string | null>(null);

  const item = itemQuery.data;

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: orpc.inbox.key() });
    await queryClient.invalidateQueries({ queryKey: orpc.routes.key() });
  }

  async function decide(decision: TriageDecision, label: string) {
    if (!item || deciding) return;
    setDeciding(label);
    try {
      const next = await client.inbox.decide({
        id: item.id,
        decision,
        remember: remember && item.host && decision.kind === "route" ? "host" : null,
      });
      queryClient.setQueryData(orpc.inbox.get.queryKey({ input: { id: item.id } }), next);
      void queryClient.invalidateQueries({ queryKey: orpc.inbox.list.key() });
      void queryClient.invalidateQueries({ queryKey: orpc.inbox.stats.key() });
      if (decision.kind === "dismiss") router.back();
    } catch (e) {
      Alert.alert("Couldn't apply", errorMessage(e));
    } finally {
      setDeciding(null);
    }
  }

  if (!item) {
    return (
      <>
        <Stack.Screen options={{ title: "" }} />
        <Host style={{ flex: 1 }}>
          {itemQuery.error ? (
            <ContentUnavailableView
              title="Couldn't load"
              systemImage="exclamationmark.triangle"
              description={errorMessage(itemQuery.error)}
            />
          ) : (
            <ProgressView />
          )}
        </Host>
      </>
    );
  }

  const allRoutes = routes.data ?? [];
  const routeById = new Map<string, Route>(allRoutes.map((r) => [r.id, r]));
  const proposal = item.proposal;
  const open = item.status !== "done" && item.status !== "dismissed";

  return (
    <>
      <Stack.Screen options={{ title: proposal ? "Proposal" : (item.host ?? "Inbox item") }} />
      <Host style={{ flex: 1 }}>
        <Form modifiers={[refreshable(refresh)]}>
          {saved ? (
            <Section>
              <HStack spacing={10}>
                <Image systemName="checkmark.circle.fill" color="green" size={20} />
                <Text>Saved to inbox</Text>
                <Spacer />
              </HStack>
            </Section>
          ) : null}

          {proposal ? (
            <ProposalSections item={item} proposal={proposal} />
          ) : (
            <CapturedSection item={item} />
          )}
          <StatusSection item={item} routeById={routeById} />
          {!open ? null : proposal ? (
            // Proposals only take accept or dismiss: no routes, "Just save" or "Remember".
            <ProposalDecideSection
              item={item}
              proposal={proposal}
              deciding={deciding}
              onDecide={(d, label) => void decide(d, label)}
            />
          ) : (
            <DecideSection
              item={item}
              routes={allRoutes}
              routeById={routeById}
              routesLoading={routes.isPending}
              remember={remember}
              onRememberChange={setRemember}
              deciding={deciding}
              onDecide={(d, label) => void decide(d, label)}
            />
          )}
          {item.status === "new" ? null : <SeenBeforeSection item={item} />}
        </Form>
      </Host>
    </>
  );
}

function CapturedSection({ item }: { item: InboxItem }) {
  const s = item.signals;
  const url = item.url ?? item.normalizedUrl;
  const types = s.jsonLdTypes?.length ? s.jsonLdTypes.join(", ") : null;
  return (
    <Section>
      {item.title && item.title !== url && item.title !== item.normalizedUrl ? (
        <Text modifiers={[bold()]}>{item.title}</Text>
      ) : url ? null : (
        <Text modifiers={[bold()]}>{inboxTitle(item)}</Text>
      )}
      {url ? (
        <Button onPress={() => openUrl(url)} modifiers={[primary]}>
          <HStack spacing={10}>
            <Text modifiers={[foregroundStyle("blue"), lineLimit(2), subheadline]}>{url}</Text>
            <Spacer />
            <Image systemName="safari" color="blue" size={15} />
          </HStack>
        </Button>
      ) : null}
      {item.text && item.text !== url ? (
        <Text modifiers={[secondary, subheadline, textSelection(true)]}>{item.text}</Text>
      ) : null}
      {item.host ? (
        <LabeledContent label="Host">
          <Text modifiers={[secondary]}>{item.host}</Text>
        </LabeledContent>
      ) : null}
      {s.siteName ? (
        <LabeledContent label="Site">
          <Text modifiers={[secondary]}>{s.siteName}</Text>
        </LabeledContent>
      ) : null}
      {types ? (
        <LabeledContent label="Page type">
          <Text modifiers={[secondary, lineLimit(2)]}>{types}</Text>
        </LabeledContent>
      ) : s.ogType ? (
        <LabeledContent label="Page type">
          <Text modifiers={[secondary]}>{s.ogType}</Text>
        </LabeledContent>
      ) : null}
      {s.caption ? (
        <VStack alignment="leading" spacing={2}>
          <Text modifiers={[secondary, footnote]}>Caption</Text>
          <Text modifiers={[subheadline, lineLimit(6)]}>{s.caption}</Text>
        </VStack>
      ) : null}
      <LabeledContent label="Captured">
        <Text modifiers={[secondary]}>{relativeTime(item.createdAt)}</Text>
      </LabeledContent>
    </Section>
  );
}

function StatusSection({ item, routeById }: { item: InboxItem; routeById: Map<string, Route> }) {
  const route = item.routeId ? routeById.get(item.routeId) : undefined;
  const recordId = item.recordId;
  const duplicate = item.duplicateOf;
  return (
    <Section title="Status">
      <HStack spacing={10}>
        {item.status === "new" ? <ProgressView /> : null}
        <Text modifiers={[foregroundStyle(INBOX_STATUS_COLOR[item.status])]}>
          {INBOX_STATUS_LABEL[item.status]}
        </Text>
        <Spacer />
        {route ? <Text modifiers={[secondary, lineLimit(1)]}>{routePath(route)}</Text> : null}
      </HStack>
      {item.error ? (
        <Text modifiers={[foregroundStyle("red"), subheadline, textSelection(true)]}>
          {item.error}
        </Text>
      ) : null}
      {recordId ? (
        <Button
          onPress={() => router.push({ pathname: "/record/[id]", params: { id: recordId } })}
          modifiers={[primary]}
        >
          <HStack spacing={10}>
            <Image systemName="doc.text" color="blue" size={17} />
            <Text>Open record</Text>
            <Spacer />
            <Image systemName="chevron.right" color="gray" size={13} />
          </HStack>
        </Button>
      ) : null}
      {item.runStatus ? (
        <LabeledContent label="Destination">
          <HStack spacing={6}>
            {item.runStatus === "queued" ||
            item.runStatus === "running" ||
            item.runStatus === "retrying" ? (
              <ProgressView />
            ) : null}
            <Text
              modifiers={[
                foregroundStyle(
                  item.runStatus === "failed"
                    ? "red"
                    : item.runStatus === "succeeded"
                      ? "green"
                      : "gray",
                ),
              ]}
            >
              {RUN_LABEL[item.runStatus] ?? item.runStatus}
            </Text>
          </HStack>
        </LabeledContent>
      ) : null}
      {duplicate ? (
        <Button
          onPress={() => router.push({ pathname: "/inbox/[id]", params: { id: duplicate.id } })}
          modifiers={[primary]}
        >
          <HStack spacing={10}>
            <Image systemName="doc.on.doc" color="orange" size={15} />
            <Text modifiers={[subheadline]}>
              {`Captured before, ${relativeTime(duplicate.createdAt)} (${INBOX_STATUS_LABEL[duplicate.status]})`}
            </Text>
            <Spacer />
          </HStack>
        </Button>
      ) : null}
      {item.otherWorkspace && !item.proposal ? (
        <MoveSuggestion item={item} other={item.otherWorkspace} />
      ) : null}
    </Section>
  );
}

function DecideSection({
  item,
  routes,
  routeById,
  routesLoading,
  remember,
  onRememberChange,
  deciding,
  onDecide,
}: {
  item: InboxItem;
  routes: Route[];
  routeById: Map<string, Route>;
  routesLoading: boolean;
  remember: boolean;
  onRememberChange: (on: boolean) => void;
  deciding: string | null;
  onDecide: (decision: TriageDecision, label: string) => void;
}) {
  const suggestion = item.suggestion;
  // Candidates are the leaves rules left open; with none recorded, offer every leaf.
  const candidateIds = item.candidates.length
    ? item.candidates
    : routes.filter((r) => !r.isGroup).map((r) => r.id);
  const candidates = candidateIds
    .map((rid) => routeById.get(rid))
    .filter((r): r is Route => Boolean(r));
  // The suggestion first, pre-selected.
  candidates.sort((a, b) =>
    a.id === suggestion?.routeId ? -1 : b.id === suggestion?.routeId ? 1 : 0,
  );
  const busy = deciding !== null;

  function routeButton(route: Route) {
    const suggested = suggestion?.routeId === route.id;
    const path = routePath(route);
    const label = suggested && suggestion?.needsApproval ? `Approve: ${path}` : path;
    const target = [route.typeName, route.destinationName].filter(Boolean).join(" + ");
    return (
      <Button
        key={route.id}
        onPress={() => onDecide({ kind: "route", routeId: route.id }, path)}
        modifiers={[primary, disabled(busy)]}
      >
        <HStack spacing={10}>
          <Image
            systemName={suggested ? "checkmark.circle.fill" : "circle"}
            color={suggested ? "blue" : "gray"}
            size={20}
          />
          <VStack alignment="leading" spacing={2}>
            <Text modifiers={suggested ? [bold()] : []}>{label}</Text>
            {suggested && suggestion ? (
              <Text modifiers={[secondary, footnote, lineLimit(2)]}>
                {[
                  `${suggestion.decidedBy === "rule" ? "Rule" : "Suggested"} · ${percent(suggestion.confidence)}`,
                  suggestion.reason,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            ) : target ? (
              <Text modifiers={[secondary, footnote, lineLimit(1)]}>{target}</Text>
            ) : null}
          </VStack>
          <Spacer />
          {deciding === path ? <ProgressView /> : null}
        </HStack>
      </Button>
    );
  }

  return (
    <>
      <Section
        title={item.status === "failed" ? "Try again" : "Send to"}
        footer={
          item.status === "new" ? (
            <Text>Still processing; a suggestion may appear.</Text>
          ) : undefined
        }
      >
        {routesLoading ? (
          <ProgressView />
        ) : candidates.length ? (
          candidates.map(routeButton)
        ) : (
          <Text modifiers={[secondary]}>No categories yet. Add them on the web.</Text>
        )}
        {item.host ? (
          <Toggle
            label={`Remember for ${item.host}`}
            isOn={remember}
            onIsOnChange={onRememberChange}
          />
        ) : null}
      </Section>
      <Section>
        <Button
          onPress={() => onDecide({ kind: "save" }, "save")}
          modifiers={[primary, disabled(busy)]}
        >
          <HStack spacing={10}>
            <Image systemName="tray.and.arrow.down" color="blue" size={17} />
            <Text>Just save</Text>
            <Spacer />
            {deciding === "save" ? <ProgressView /> : null}
          </HStack>
        </Button>
        <Button
          role="destructive"
          onPress={() => onDecide({ kind: "dismiss" }, "dismiss")}
          modifiers={[disabled(busy)]}
        >
          <HStack spacing={10}>
            <Image systemName="xmark.bin" color="red" size={17} />
            <Text modifiers={[foregroundStyle("red")]}>Dismiss</Text>
            <Spacer />
            {deciding === "dismiss" ? <ProgressView /> : null}
          </HStack>
        </Button>
      </Section>
    </>
  );
}

/** A rule in another workspace matched: offer to move the item there. */
function MoveSuggestion({
  item,
  other,
}: {
  item: InboxItem;
  other: NonNullable<InboxItem["otherWorkspace"]>;
}) {
  const [moving, setMoving] = useState(false);
  async function move() {
    setMoving(true);
    try {
      await client.inbox.move({ id: item.id, workspaceId: other.id });
      await queryClient.invalidateQueries({ queryKey: orpc.inbox.key() });
      Alert.alert("Moved", `It's in ${other.name} now, and will be filed there.`);
      router.back();
    } catch (e) {
      Alert.alert("Couldn't move it", errorMessage(e));
    } finally {
      setMoving(false);
    }
  }
  return (
    <VStack alignment="leading" spacing={6}>
      <Text modifiers={[secondary, subheadline]}>
        {`Probably belongs in ${other.name} (rule “${other.ruleName}”).`}
      </Text>
      <Button onPress={() => void move()} modifiers={[disabled(moving)]}>
        <Text>{moving ? "Moving…" : `Move to ${other.name}`}</Text>
      </Button>
    </VStack>
  );
}

const SIGHTING_ICON = {
  inbox: "tray",
  record: "doc.text",
  run: "paperplane",
} as const satisfies Record<Sighting["kind"], string>;

/** "Where have I seen this URL?": earlier captures, records and sends with the same URL. */
function SeenBeforeSection({ item }: { item: InboxItem }) {
  const query = useQuery(orpc.inbox.sightings.queryOptions({ input: { id: item.id } }));
  const current = useQuery(orpc.me.get.queryOptions()).data?.currentWorkspaceId;
  const found = query.data ?? [];
  if (!found.length) return null;
  const open = (s: Sighting) => {
    if (s.workspaceId !== current) return;
    if (s.kind === "inbox") router.push({ pathname: "/inbox/[id]", params: { id: s.id } });
    if (s.kind === "record") router.push({ pathname: "/record/[id]", params: { id: s.id } });
  };
  return (
    <Section title="Seen before">
      {found.map((s) => (
        <Button key={`${s.kind}:${s.id}`} onPress={() => open(s)} modifiers={[primary]}>
          <HStack spacing={10}>
            <Image systemName={SIGHTING_ICON[s.kind]} size={15} />
            <VStack alignment="leading" spacing={2}>
              <Text modifiers={[lineLimit(1)]}>{s.title ?? "Untitled"}</Text>
              <Text modifiers={[secondary, footnote]}>
                {[s.workspaceId === current ? null : s.workspaceName, s.status, relativeTime(s.at)]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            </VStack>
            <Spacer />
          </HStack>
        </Button>
      ))}
    </Section>
  );
}
