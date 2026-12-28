import { retry } from "@vidya/shared";
import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import { clearLastNotificationResponse, useLastNotificationResponse } from "expo-notifications";
import { Stack, router } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { AppState } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import "@/i18n";
import { startAlerts } from "@/alerts";
import { SessionProvider, may, useSession } from "@/session";
import { c } from "@/colors";

void SplashScreen.preventAutoHideAsync();

const client = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, retry, networkMode: "always" },
    mutations: { networkMode: "always" },
  },
});
// Coming back to the app loads fresh data, and notices a blocked login
AppState.addEventListener("change", (state) => focusManager.setFocused(state === "active"));

function Screens() {
  const me = useSession();
  const ready = !!me && !me.must_change_password;
  // The app works without alerts, so a problem here stops nothing
  useEffect(() => { if (ready) startAlerts().catch(() => undefined); }, [ready]);
  const pressed = useLastNotificationResponse();
  useEffect(() => {
    if (!ready || !pressed) return;
    clearLastNotificationResponse();
    router.navigate("/notifications");
  }, [ready, pressed]);
  return (
    <Stack screenOptions={{ headerShown: false, animation: "fade", contentStyle: { backgroundColor: c.ink } }}>
      <Stack.Protected guard={!me}>
        <Stack.Screen name="login" />
      </Stack.Protected>
      <Stack.Protected guard={!!me?.must_change_password}>
        <Stack.Screen name="first-password" />
      </Stack.Protected>
      <Stack.Protected guard={ready}>
        <Stack.Screen name="index" />
        <Stack.Screen name="account" />
        <Stack.Screen name="password" />
        <Stack.Screen name="notifications" />
        <Stack.Screen name="bus" />
      </Stack.Protected>
      <Stack.Protected guard={ready && may(me, "SEND_NOTIFICATIONS")}>
        <Stack.Screen name="send" />
      </Stack.Protected>
    </Stack>
  );
}

/** The splash picture leaves when the first real screen is ready. */
function HideSplash() {
  useEffect(() => void SplashScreen.hideAsync(), []);
  return null;
}

export default function Layout() {
  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <QueryClientProvider client={client}>
        <SessionProvider>
          <Screens />
        </SessionProvider>
      </QueryClientProvider>
      <HideSplash />
    </SafeAreaProvider>
  );
}
