import { byStop, get, localName, nextBoarding, number, type Boarding, type Schema } from "@vidya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api } from "@/api";
import { c } from "@/colors";
import { useMe } from "@/session";
import { TopBar } from "@/TopBar";
import { Box, ErrorLine, Heading, Loading, Press, Problem, Screen, T, black, usePull } from "@/ui";

type Trip = Schema["BusTrip"];
type Rider = Schema["Rider"];
const key = ["bus"];

/** For the driver of the trip `trip`: each stop with its children, and a tap for each child who gets on. */
export default function BusStopsScreen() {
  const { t } = useTranslation();
  const { trip: id } = useLocalSearchParams<{ trip: string }>();
  // The same list as the bus page, so that both show the same taps
  const q = useQuery({ queryKey: [...key, "stops"], queryFn: () => get(api.GET("/api/v1/me/bus-trips")), refetchInterval: 10_000 });
  const me = useMe();
  // From the side menu without a trip: the own one on its way, else the first own one
  const mine = q.data?.filter((x) => x.driver_login_id === me.login_id) ?? [];
  const trip = mine.find((x) => x.id === Number(id)) ?? mine.find((x) => x.live) ?? mine[0];
  return (
    <Screen row={<TopBar />} title={t("busStops.driverTitle")} refreshControl={usePull(q.refetch)}>
      {q.isPending ? <Loading /> : !q.data ? <Problem error={q.error} retry={() => void q.refetch()} /> : !trip ? (
        <Box><T kind="strong">{t("bus.noMine")}</T></Box>
      ) : <Stops trip={trip} error={q.error} />}
    </Screen>
  );
}

function Stops({ trip: x, error }: { trip: Trip; error: unknown }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const onBus = x.students.filter((r) => r.boarding === "ON").length;
  const tap = useMutation({
    mutationFn: ({ child, state }: { child: string; state: Boarding }) =>
      get(api.POST("/api/v1/me/bus-trips/{id}/boarding", { params: { path: { id: x.id } }, body: { student_id: child, state } })),
    // At once on the screen; the next load says what the server has. A load under way would undo it
    onMutate: async ({ child, state }) => {
      await client.cancelQueries({ queryKey: key });
      client.setQueryData<Trip[]>([...key, "stops"], (all) => all?.map((trip) => trip.id !== x.id ? trip : {
        ...trip, students: trip.students.map((r) => (r.student_id === child ? { ...r, boarding: state } : r)),
      }));
    },
    onSettled: () => void client.invalidateQueries({ queryKey: key }),
  });
  const { at, without } = byStop(x.stops, x.students);
  const groups = [...at.map((g) => ({ title: `${g.stop.due_at} ${g.stop.name}`, children: g.children })), { title: t("busStops.withoutStop"), children: without }];
  const live = !!x.live;
  return (
    <>
      <View style={[black, s.card]}>
        <T kind="heading" color={c.white}>{t("busStops.onBus", { n: number(onBus), m: number(x.students.length) })}</T>
        <T kind="small" color={c.line}>{x.bus_name} · {t(`bus.${x.direction}`)}</T>
        <T kind="small" color={c.line}>{t("busStops.parentsHear")}</T>
      </View>
      <T color={c.muted}>{live ? t("busStops.driverHelp") : t("busStops.startFirst")}</T>
      <ErrorLine error={tap.error ?? error} />
      {groups.filter((g) => g.children.length).map((g) => (
        <View key={g.title} style={s.group}>
          <Heading>{g.title}</Heading>
          {g.children.map((r) => <Child key={r.student_id} rider={r} live={live} onPress={() => tap.mutate({ child: r.student_id, state: nextBoarding(r.boarding as Boarding) })} />)}
        </View>
      ))}
    </>
  );
}

/** A child is a button: Not on yet, On the bus, Not coming. Told apart by words and border, not by colour alone. */
function Child({ rider: r, live, onPress }: { rider: Rider; live: boolean; onPress: () => void }) {
  const { t } = useTranslation();
  const state = r.boarding === "ON" || r.boarding === "NOT_COMING" ? r.boarding : null;
  const text = state ? t(`busStops.${state}`) : t("busStops.notOn");
  const on = state === "ON";
  return (
    <Press disabled={!live} accessibilityState={{ disabled: !live }} accessibilityLabel={`${localName(r)}, ${text}`} onPress={onPress}
      style={[s.child, on ? black : state ? s.away : s.waiting, !live && s.dim]}>
      <T kind="strong" color={on ? c.white : c.ink} numberOfLines={1} style={s.fill}>{localName(r)}</T>
      <T kind="small" color={on ? c.white : c.muted}>{text}</T>
    </Press>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  card: { borderRadius: 28, padding: 18, gap: 4 },
  group: { gap: 8 },
  child: { flexDirection: "row", alignItems: "center", gap: 12, borderRadius: 20, paddingHorizontal: 16, minHeight: 56, borderCurve: "continuous" },
  waiting: { backgroundColor: c.white, borderWidth: 1, borderColor: c.line },
  away: { backgroundColor: c.white, borderWidth: 2, borderStyle: "dashed", borderColor: c.ink },
  dim: { opacity: 0.6 },
});
