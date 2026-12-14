import "@/global.css";
import { QueryClientProvider } from "@tanstack/react-query";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect } from "react";

import { authClient } from "@/lib/auth-client";
import { queryClient } from "@/lib/orpc";
import { useShareReceiver } from "@/lib/use-share-receiver";

void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session?.user);
  useShareReceiver(isPending ? null : signedIn);

  useEffect(() => {
    if (!isPending) void SplashScreen.hideAsync();
  }, [isPending]);

  if (isPending) return null;

  return (
    <QueryClientProvider client={queryClient}>
      <Stack screenOptions={{ headerLargeTitle: true }}>
        <Stack.Protected guard={signedIn}>
          <Stack.Screen name="index" options={{ title: "scrapbook" }} />
          <Stack.Screen name="types/[id]" options={{ title: "" }} />
          <Stack.Screen name="needs-fixing" options={{ title: "Needs fixing" }} />
          <Stack.Screen name="inbox/index" options={{ title: "Inbox" }} />
          <Stack.Screen name="inbox/[id]" options={{ title: "", headerLargeTitle: false }} />
          <Stack.Screen name="record/[id]" options={{ title: "", headerLargeTitle: false }} />
          <Stack.Screen name="inbox/accept/[id]" options={{ title: "", headerLargeTitle: false }} />
          <Stack.Screen
            name="enrich"
            options={{ presentation: "modal", headerLargeTitle: false, title: "" }}
          />
          <Stack.Screen
            name="pick-relation"
            options={{ presentation: "modal", headerLargeTitle: false, title: "" }}
          />
        </Stack.Protected>
        <Stack.Protected guard={!signedIn}>
          <Stack.Screen name="sign-in" options={{ title: "scrapbook" }} />
        </Stack.Protected>
      </Stack>
    </QueryClientProvider>
  );
}
