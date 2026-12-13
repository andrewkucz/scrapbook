import { Button, Form, Host, LabeledContent, Section, Text } from "@expo/ui/swift-ui";
import { foregroundStyle, refreshable } from "@expo/ui/swift-ui/modifiers";
import { useQuery } from "@tanstack/react-query";
import { View } from "react-native";

import { authClient } from "@/lib/auth-client";
import { orpc, queryClient } from "@/lib/orpc";

const secondary = foregroundStyle({ type: "hierarchical", style: "secondary" });

function Value({ children }: { children: string }) {
  return <Text modifiers={[secondary]}>{children}</Text>;
}

export default function HomeScreen() {
  const me = useQuery(orpc.me.get.queryOptions());
  const health = useQuery(orpc.system.health.queryOptions());

  const workspace = me.data?.workspaces.find((w) => w.id === me.data?.currentWorkspaceId);

  async function refresh() {
    await queryClient.invalidateQueries();
  }

  async function signOut() {
    await authClient.signOut();
    queryClient.clear();
  }

  return (
    <View className="flex-1">
      <Host style={{ flex: 1 }}>
        <Form modifiers={[refreshable(refresh)]}>
          <Section title="Account">
            {me.data ? (
              <>
                <LabeledContent label="Name">
                  <Value>{me.data.user.name}</Value>
                </LabeledContent>
                <LabeledContent label="Email">
                  <Value>{me.data.user.email}</Value>
                </LabeledContent>
              </>
            ) : (
              <Text modifiers={[secondary]}>
                {me.error ? `Error: ${me.error.message}` : "Loading…"}
              </Text>
            )}
          </Section>
          <Section title="Workspace">
            <LabeledContent label="Current">
              <Value>{workspace ? workspace.name : me.isPending ? "…" : "None"}</Value>
            </LabeledContent>
            <LabeledContent label="Workspaces">
              <Value>{me.data ? String(me.data.workspaces.length) : "…"}</Value>
            </LabeledContent>
          </Section>
          <Section title="Server">
            <LabeledContent label="API">
              <Value>
                {health.data
                  ? health.data.ok
                    ? "OK"
                    : "Degraded"
                  : health.error
                    ? "Unreachable"
                    : "…"}
              </Value>
            </LabeledContent>
            <LabeledContent label="Database">
              <Value>{health.data ? (health.data.db ? "Up" : "Down") : "…"}</Value>
            </LabeledContent>
            <LabeledContent label="Jobs">
              <Value>
                {health.data ? (health.data.jobs.running ? "Running" : "Stopped") : "…"}
              </Value>
            </LabeledContent>
          </Section>
          <Section>
            <Button label="Sign out" role="destructive" onPress={() => void signOut()} />
          </Section>
        </Form>
      </Host>
    </View>
  );
}
