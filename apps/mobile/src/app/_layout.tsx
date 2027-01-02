import { Failure, retry, startsFromClasses, type About } from "@vidya/shared";
import { MutationCache, QueryCache, QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import { clearLastNotificationResponse, useLastNotificationResponse } from "expo-notifications";
import { Stack, router } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { AppState } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import "@/i18n";
import { startAlerts, startInboxPoll } from "@/alerts";
import { useSending } from "@/attendance";
import { isBusReminder, syncBusReminders } from "@/busReminders";
import { syncPush, watchPush } from "@/push";
import { startPushSession } from "@/pushLifecycle";
import { pageOf } from "@/messages";
import { SessionProvider, hasPassword, may, seesAnyWeek, seesAttendance, seesBus, seesChildLeave, seesFeeDesk, seesFees, seesHomework, seesLibrary, seesPtm, seesResults, seesSyllabus, setsPtm, seesMyDays, seesMyLeave, seesParentRequests, seesTimetable, useSession, uses, worksHere } from "@/session";
import { c } from "@/colors";

void SplashScreen.preventAutoHideAsync();

/** A part of the app went off while it was open: ask again what the school has. Its pages close by themselves. */
const onError = (e: Error) => {
  if (e instanceof Failure && e.code === "module_off") void client.invalidateQueries({ queryKey: ["me"] });
};
const client: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: {
    queries: { staleTime: 30_000, retry, networkMode: "always" },
    mutations: { networkMode: "always" },
  },
});
// Coming back to the app loads fresh data, and notices a blocked login
AppState.addEventListener("change", (state) => focusManager.setFocused(state === "active"));

function Screens() {
  const me = useSession();
  const { i18n } = useTranslation();
  const ready = !!me && !me.must_change_password;
  const driver = !!me && uses(me, "BUSES") && me.roles.includes("DRIVER");
  const works = !!me && worksHere(me);
  // The app works without alerts, so a problem here stops nothing
  useEffect(() => {
    if (!ready) return;
    void startInboxPoll().catch(() => undefined);
    return startPushSession(startAlerts, syncPush, watchPush);
  }, [ready]);
  useEffect(() => {
    if (!ready) return;
    const sync = () => { void syncBusReminders(driver).catch(() => undefined); };
    sync();
    if (!driver) return;
    const foreground = AppState.addEventListener("change", (state) => { if (state === "active") sync(); });
    const interval = setInterval(() => { if (AppState.currentState === "active") sync(); }, 60_000);
    return () => { foreground.remove(); clearInterval(interval); };
  }, [driver, i18n.language, ready]);
  useSending(ready);
  const pressed = useLastNotificationResponse();
  useEffect(() => {
    if (!ready || !pressed) return;
    clearLastNotificationResponse();
    const { identifier, content } = pressed.notification.request;
    if (isBusReminder(identifier)) {
      const trip = content.data?.busTrip;
      if (driver && typeof trip === "number") {
        void client.invalidateQueries({ queryKey: ["bus"] });
        router.navigate({ pathname: "/bus", params: { trip } });
      }
      return;
    }
    if (content.data?.screen === "inbox") {
      void client.invalidateQueries({ queryKey: ["inbox"] });
      router.navigate("/notifications");
      return;
    }
    const about = content.data?.about as About | undefined;
    // The page can be open already, with what was there before the message
    void client.invalidateQueries({ queryKey: [about === "SUBSTITUTE" ? "timetable" : about === "PAYSLIP" ? "payslips" : about?.startsWith("STUDENT_") ? "studentLeave" : "leave"] });
    router.navigate(pageOf(me, about ?? null) ?? "/notifications");
  }, [driver, me, ready, pressed]);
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
        <Stack.Screen name="notifications" />
      </Stack.Protected>
      <Stack.Protected guard={ready && may(me, "OPEN_AS")}>
        <Stack.Screen name="open-as" />
      </Stack.Protected>
      <Stack.Protected guard={ready && hasPassword(me)}>
        <Stack.Screen name="password" />
      </Stack.Protected>
      <Stack.Protected guard={ready && startsFromClasses(me)}>
        <Stack.Screen name="class" />
      </Stack.Protected>
      <Stack.Protected guard={ready && seesAttendance(me)}>
        <Stack.Screen name="attendance" />
      </Stack.Protected>
      {/* The requests also open while the part is off, to look at them */}
      <Stack.Protected guard={ready && (seesChildLeave(me) || may(me, "SEE_STUDENT_LEAVE"))}>
        <Stack.Screen name="student-leave" />
      </Stack.Protected>
      <Stack.Protected guard={ready && seesMyDays(me)}>
        <Stack.Screen name="my-days" />
      </Stack.Protected>
      <Stack.Protected guard={ready && seesMyLeave(me)}>
        <Stack.Screen name="my-leave" />
      </Stack.Protected>
      <Stack.Protected guard={ready && works}>
        <Stack.Screen name="payslips" />
      </Stack.Protected>
      <Stack.Protected guard={ready && uses(me, "CALENDAR")}>
        <Stack.Screen name="calendar" />
      </Stack.Protected>
      <Stack.Protected guard={ready && seesHomework(me)}>
        <Stack.Screen name="homework" />
      </Stack.Protected>
      <Stack.Protected guard={ready && seesLibrary(me)}>
        <Stack.Screen name="library" />
      </Stack.Protected>
      <Stack.Protected guard={ready && seesFees(me)}>
        <Stack.Screen name="fees" />
      </Stack.Protected>
      <Stack.Protected guard={ready && seesFeeDesk(me)}>
        <Stack.Screen name="fee-desk" />
      </Stack.Protected>
      <Stack.Protected guard={ready && (seesPtm(me) || setsPtm(me))}>
        <Stack.Screen name="ptm" />
      </Stack.Protected>
      <Stack.Protected guard={ready && seesSyllabus(me)}>
        <Stack.Screen name="syllabus" />
      </Stack.Protected>
      <Stack.Protected guard={ready && seesResults(me)}>
        <Stack.Screen name="report-card" />
      </Stack.Protected>
      <Stack.Protected guard={ready && startsFromClasses(me) && uses(me, "EXAMS")}>
        <Stack.Screen name="class-tests" />
        <Stack.Screen name="term-marks" />
      </Stack.Protected>
      <Stack.Protected guard={ready && (seesTimetable(me) || seesAnyWeek(me))}>
        <Stack.Screen name="timetable" />
      </Stack.Protected>
      <Stack.Protected guard={ready && seesBus(me)}>
        <Stack.Screen name="bus" />
      </Stack.Protected>
      <Stack.Protected guard={ready && seesBus(me) && uses(me, "BUS_STOPS") && me.roles.includes("DRIVER")}>
        <Stack.Screen name="bus-stops" />
      </Stack.Protected>
      <Stack.Protected guard={ready && may(me, "SEND_NOTIFICATIONS") && uses(me, "NOTICES")}>
        <Stack.Screen name="send" />
      </Stack.Protected>
      {/* Both also while the part is off: a parent still reads what was answered or issued */}
      <Stack.Protected guard={ready && (me.roles.includes("PARENT") || seesParentRequests(me))}>
        <Stack.Screen name="requests" />
      </Stack.Protected>
      <Stack.Protected guard={ready && me.roles.includes("PARENT")}>
        <Stack.Screen name="certificates" />
      </Stack.Protected>
      <Stack.Protected guard={ready && may(me, "MANAGE_LOGINS")}>
        <Stack.Screen name="passwords" />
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
