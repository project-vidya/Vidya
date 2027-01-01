import { busState, get, localName, number } from "@vidya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import ListChecks from "lucide-react-native/icons/list-checks";
import Phone from "lucide-react-native/icons/phone";
import Play from "lucide-react-native/icons/play";
import Square from "lucide-react-native/icons/square";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, ScrollView, StyleSheet, Switch, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api, type Schema } from "@/api";
import { BusMap } from "@/BusMap";
import { c } from "@/colors";
import { icons } from "@/icons";
import { useMe, uses } from "@/session";
import { TopBar } from "@/TopBar";
import { endTrip, sendingTrip, startTrip } from "@/trip";
import { Button, Choice, ErrorLine, IconButton, Loading, Picture, Popup, Problem, Screen, T, black } from "@/ui";

type Trip = Schema["BusTrip"];
const load = async () => ({ trips: await get(api.GET("/api/v1/me/bus-trips")), sending: await sendingTrip() });

/** The map is the page. The driver starts and stops in the bar at the bottom, parents see the bus of their children and its driver there. */
export default function BusScreen() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const q = useQuery({ queryKey: ["bus"], queryFn: load, refetchInterval: 5_000, staleTime: 0 });
  const { trip: chosen } = useLocalSearchParams<{ trip?: string }>();
  const [bar, setBar] = useState(200);
  const trips = q.data?.trips ?? [];
  if (!trips.length) {
    return (
      <Screen row={<TopBar />} title={t("home.bus")}>
        {q.isPending ? <Loading /> : !q.data ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
          <View style={s.empty}>
            <Picture of={icons.bus} style={s.big} />
            <T kind="heading" style={s.center}>{t("bus.noMine")}</T>
            <T color={c.muted} style={s.center}>{t("bus.noMineText")}</T>
          </View>
        )}
      </Screen>
    );
  }
  // Without a choice the one that is on its way
  const trip = trips.find((x) => x.id === Number(chosen)) ?? trips.find((x) => x.live) ?? trips[0]!;
  const { lat, lng } = trip.live ?? {};
  return (
    <View style={s.fill}>
      <BusMap key={trip.id} at={lat != null && lng != null ? { lat, lng } : undefined} top={insets.top + 70} bottom={bar} />
      <View style={[s.top, { paddingTop: insets.top + 10 }]} pointerEvents="box-none"><TopBar look="black" /></View>
      <View style={[s.bottom, { paddingBottom: insets.bottom + 10 }]} onLayout={(e) => setBar(e.nativeEvent.layout.height)} pointerEvents="box-none">
        {trips.length > 1 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.chips} contentContainerStyle={s.chipRow}>
            {trips.map((x) => <Choice key={x.id} text={`${x.bus_name}, ${t(`bus.${x.direction}`)}`} on={x === trip} onPress={() => router.setParams({ trip: String(x.id) })} />)}
          </ScrollView>
        )}
        {q.error && <View style={s.error}><ErrorLine error={q.error} /></View>}
        <Bar key={trip.id} trip={trip} sending={q.data?.sending === trip.id} changed={() => q.refetch()} />
      </View>
    </View>
  );
}

function Bar({ trip: x, sending, changed }: { trip: Trip; sending: boolean; changed: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const mine = x.driver_login_id === useMe().login_id;
  const state = busState(x.live);
  const hours = { from: x.track_from, to: x.track_to };
  return (
    <View style={[black, s.bar]}>
      <View style={s.row}>
        <Picture of={icons.bus} />
        <View style={s.fill}>
          <T kind="heading" color={c.white} numberOfLines={1}>{x.bus_name}</T>
          <T kind="small" color={c.line}>{x.registration_no}</T>
        </View>
        <View style={s.right}>
          <T kind="small" color={c.white} style={s.strong}>{t(state.key, { at: state.at })}</T>
          <T kind="small" color={c.line}>{t("bus.hours", hours)}</T>
        </View>
      </View>
      <View style={s.line} />
      {mine ? <Driving trip={x} sending={sending} changed={changed} /> : (
        <View style={s.row}>
          <View style={s.fill}>
            <T kind="small" color={c.line}>{t("bus.driver")}</T>
            <T kind="strong" color={c.white} numberOfLines={1}>{x.driver_name}</T>
            {x.driver_phone && <T kind="small" color={c.white}>{x.driver_phone}</T>}
            <T kind="small" color={c.line} numberOfLines={1}>{x.students.map(localName).join(", ")}</T>
          </View>
          {x.driver_phone && <IconButton look="white" icon={Phone} label={t("bus.call")} onPress={() => void Linking.openURL(`tel:${x.driver_phone!.replace(/[^\d+]/g, "")}`)} />}
        </View>
      )}
      {!mine && <Alerts trip={x} />}
    </View>
  );
}

function Driving({ trip: x, sending, changed }: { trip: Trip; sending: boolean; changed: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const [ask, setAsk] = useState(false);
  const start = useMutation({
    mutationFn: async () => { const ok = await startTrip(x.id); await changed(); return ok; },
    onSettled: () => setAsk(false),
  });
  const stop = useMutation({ mutationFn: async () => { await endTrip().finally(changed); } });
  const hours = { from: x.track_from, to: x.track_to };
  const refused = start.data === false;
  const stops = uses(useMe(), "BUS_STOPS");
  const onBus = x.students.filter((r) => r.boarding === "ON").length;
  const error = refused ? t("bus.allow") : (start.error ?? stop.error);
  return (
    <>
      <T kind="small" color={c.line}>{stops && x.live ? t("busStops.onBus", { n: number(onBus), m: number(x.students.length) }) : t("bus.children", { n: number(x.students.length) })}</T>
      {stops && <Button kind="quiet" icon={ListChecks} text={t("busStops.open")} onPress={() => router.push({ pathname: "/bus-stops", params: { trip: x.id } })} />}
      {error && <View style={s.error}><ErrorLine error={error} /></View>}
      {refused && <Button kind="quiet" text={t("bus.settings")} onPress={() => void Linking.openSettings()} />}
      {sending ? <Button kind="danger" icon={Square} text={t("bus.stop")} busy={stop.isPending} onPress={() => stop.mutate()} />
        : x.open_now ? <Button kind="quiet" icon={Play} text={t("bus.start")} busy={start.isPending} onPress={() => setAsk(true)} />
        : <T color={c.white}>{t("bus.closed", hours)}</T>}
      <Popup open={ask} title={t("bus.sure")} onClose={() => setAsk(false)}>
        <T>{t("bus.sureText", hours)}</T>
        <Button icon={Play} text={t("bus.start")} busy={start.isPending} onPress={() => start.mutate()} />
        <Button kind="quiet" text={t("app.cancel")} onPress={() => setAsk(false)} />
      </Popup>
    </>
  );
}

/** For a parent: where each own child is, and the switch for the messages about the bus. */
function Alerts({ trip: x }: { trip: Trip }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const set = useMutation({
    // Busy until the page has the new state, so that the switch does not jump back for a moment
    mutationFn: async (b: { student_id: string; on: boolean }) => {
      await get(api.PUT("/api/v1/me/bus-alerts", { body: b }));
      await client.refetchQueries({ queryKey: ["bus"], exact: true });
    },
  });
  if (!uses(useMe(), "BUS_STOPS")) return null;
  const kids = x.students.filter((r) => r.alert != null);
  if (!kids.length) return null;
  return (
    <>
      <View style={s.line} />
      {kids.map((r) => {
        const stop = x.stops.find((p) => p.id === r.stop_id);
        const name = localName(r);
        const on = set.isPending && set.variables.student_id === r.student_id ? set.variables.on : !!r.alert;
        const state = x.live ? t(r.boarding === "ON" || r.boarding === "NOT_COMING" ? `busStops.${r.boarding}` : "busStops.notOn") : null;
        return (
          <View key={r.student_id} style={s.alert}>
            <View style={s.fill}>
              <T kind="strong" color={c.white} numberOfLines={1}>{state ? t("busStops.myChild", { name, state }) : t("busStops.alert")}</T>
              {state && <T kind="small" color={c.white}>{t("busStops.alert")}</T>}
              <T kind="small" color={c.line}>{stop ? t("busStops.alertText", { stop: stop.name, name }) : t("busStops.alertNoStop", { name })}</T>
              {on && <T kind="small" color={c.line}>{t("busStops.late")}</T>}
            </View>
            <Switch value={on} accessibilityLabel={`${t("busStops.alert")}, ${name}`}
              onValueChange={(v) => set.mutate({ student_id: r.student_id, on: v })} />
          </View>
        );
      })}
      {set.error && <View style={s.error}><ErrorLine error={set.error} /></View>}
    </>
  );
}

const s = StyleSheet.create({
  alert: { flexDirection: "row", alignItems: "center", gap: 12 },
  fill: { flex: 1 },
  center: { textAlign: "center" },
  strong: { fontWeight: "600" },
  big: { width: 96, height: 96 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 20 },
  // Dark behind the clock of the phone, clear above the map
  top: { position: "absolute", left: 0, right: 0, top: 0, flexDirection: "row", gap: 12, paddingHorizontal: 20, paddingBottom: 26, backgroundImage: "linear-gradient(180deg, rgba(10,12,17,0.62), rgba(10,12,17,0))" },
  bottom: { position: "absolute", left: 0, right: 0, bottom: 0, gap: 10, paddingHorizontal: 12 },
  chips: { marginHorizontal: -12 },
  chipRow: { gap: 8, paddingHorizontal: 12 },
  bar: { borderRadius: 34, padding: 18, gap: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 14 },
  right: { alignItems: "flex-end", flexShrink: 1 },
  line: { height: 1, backgroundColor: "rgba(255,255,255,0.18)" },
  error: { borderRadius: 20, padding: 12, backgroundColor: c.white },
});
