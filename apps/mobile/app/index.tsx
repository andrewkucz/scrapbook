import {
  Button,
  HStack,
  Host,
  Image,
  Form,
  LabeledContent,
  Picker,
  Section,
  Spacer,
  Text,
} from "@expo/ui/swift-ui";
import { badge, foregroundStyle, lineLimit, refreshable, tag } from "@expo/ui/swift-ui/modifiers";
import type { TypeDef } from "@scrapbook/contract";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { useEffect } from "react";
import { Alert, View } from "react-native";

import { DashboardSections } from "@/components/dashboard";
import { authClient } from "@/lib/auth-client";
import { usePendingCaptures } from "@/lib/capture-queue";
import { errorCode, errorMessage } from "@/lib/errors";
import { client, orpc, queryClient, switchWorkspace } from "@/lib/orpc";
import { getWorkspaceId } from "@/lib/workspace";

const secondary = foregroundStyle({ type: "hierarchical", style: "secondary" });
const primary = foregroundStyle({ type: "hierarchical", style: "primary" });

/** Type icons are free-form strings; only emoji render well as text. */
function emojiIcon(icon: string | null): string | null {
  return icon && /\p{Extended_Pictographic}/u.test(icon) ? icon : null;
}

function TypeRow({ type }: { type: TypeDef }) {
  const icon = emojiIcon(type.icon);
  return (
    <Button
      onPress={() => router.push(`/types/${type.id}`)}
      modifiers={[primary, badge(String(type.recordCount))]}
    >
      <HStack spacing={10}>
        {icon ? (
          <Text>{icon}</Text>
        ) : (
          <Image
            systemName={type.settings.list ? "list.bullet" : "square.stack"}
            color="gray"
            size={17}
          />
        )}
        <Text modifiers={[lineLimit(1)]}>{type.name}</Text>
        <Spacer />
        {type.invalidCount > 0 ? (
          <HStack spacing={3}>
            <Image systemName="exclamationmark.triangle.fill" color="orange" size={13} />
            <Text modifiers={[foregroundStyle("orange")]}>{String(type.invalidCount)}</Text>
          </HStack>
        ) : null}
      </HStack>
    </Button>
  );
}

export default function HomeScreen() {
  const me = useQuery(orpc.me.get.queryOptions());
  const types = useQuery(orpc.types.list.queryOptions());
  const needsFixing = useQuery(
    orpc.records.list.queryOptions({ input: { needsFixing: true, limit: 1 } }),
  );
  const inboxStats = useQuery(orpc.inbox.stats.queryOptions());
  const pending = usePendingCaptures();

  // A remembered workspace that no longer exists (or belongs to another account): fall back.
  useEffect(() => {
    if (me.error && errorCode(me.error) === "NOT_FOUND" && getWorkspaceId()) switchWorkspace(null);
  }, [me.error]);

  const workspaces = me.data?.workspaces ?? [];
  const lists = types.data?.filter((t) => t.settings.list) ?? [];
  const others = types.data?.filter((t) => !t.settings.list) ?? [];

  async function refresh() {
    await queryClient.invalidateQueries();
  }

  function newWorkspace() {
    Alert.prompt("New workspace", "Give it a name.", (name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      client.workspaces.create({ name: trimmed }).then(
        (ws) => switchWorkspace(ws.id),
        (e: unknown) => Alert.alert("Couldn't create workspace", errorMessage(e)),
      );
    });
  }

  function newList() {
    Alert.prompt("New list", "Give it a name.", (name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      client.types.create({ name: trimmed, settings: { list: true } }).then(
        (list) => {
          void queryClient.invalidateQueries({ queryKey: orpc.types.key() });
          router.push(`/types/${list.id}`);
        },
        (e: unknown) => Alert.alert("Couldn't create the list", errorMessage(e)),
      );
    });
  }

  async function signOut() {
    await authClient.signOut();
    switchWorkspace(null);
    queryClient.clear();
  }

  const fixCount = needsFixing.data?.total ?? 0;
  const open = inboxStats.data?.open;
  const inboxCount =
    (open ? (open.new ?? 0) + (open.triage ?? 0) + (open.failed ?? 0) : 0) + pending.length;

  return (
    <View className="flex-1">
      <Host style={{ flex: 1 }}>
        <Form modifiers={[refreshable(refresh)]}>
          <DashboardSections />

          <Section>
            <Button
              onPress={() => router.push("/inbox")}
              modifiers={[primary, badge(inboxCount ? String(inboxCount) : undefined)]}
            >
              <HStack spacing={10}>
                <Image systemName="tray" color={inboxCount ? "blue" : "gray"} size={17} />
                <Text>Inbox</Text>
                <Spacer />
              </HStack>
            </Button>
          </Section>

          <Section title="Workspace">
            {me.data ? (
              <Picker<string>
                label="Workspace"
                systemImage="square.grid.2x2"
                selection={me.data.currentWorkspaceId}
                onSelectionChange={(id) => switchWorkspace(id)}
              >
                {workspaces.map((w) => (
                  <Text key={w.id} modifiers={[tag(w.id)]}>
                    {w.name}
                  </Text>
                ))}
              </Picker>
            ) : (
              <Text modifiers={[secondary]}>
                {me.error ? `Error: ${errorMessage(me.error)}` : "Loading…"}
              </Text>
            )}
            <Button label="New workspace…" systemImage="plus" onPress={newWorkspace} />
          </Section>

          <Section title="Lists">
            {lists.map((t) => (
              <TypeRow key={t.id} type={t} />
            ))}
            <Button label="New list…" systemImage="plus" onPress={newList} />
          </Section>

          <Section title="Types">
            {types.data ? (
              others.length ? (
                others.map((t) => <TypeRow key={t.id} type={t} />)
              ) : (
                <Text modifiers={[secondary]}>No types yet. Create one on the web.</Text>
              )
            ) : (
              <Text modifiers={[secondary]}>
                {types.error ? `Error: ${errorMessage(types.error)}` : "Loading…"}
              </Text>
            )}
          </Section>

          <Section>
            <Button
              onPress={() => router.push("/needs-fixing")}
              modifiers={[primary, badge(fixCount ? String(fixCount) : undefined)]}
            >
              <HStack spacing={10}>
                <Image
                  systemName="exclamationmark.triangle"
                  color={fixCount ? "orange" : "gray"}
                  size={17}
                />
                <Text>Needs fixing</Text>
                <Spacer />
              </HStack>
            </Button>
          </Section>

          <Section title="Account">
            <LabeledContent label="Signed in as">
              <Text modifiers={[secondary]}>{me.data?.user.email ?? "…"}</Text>
            </LabeledContent>
            <Button label="Sign out" role="destructive" onPress={() => void signOut()} />
          </Section>
        </Form>
      </Host>
    </View>
  );
}
