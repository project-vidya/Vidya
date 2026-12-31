import { aboutChild, aboutOf, circularTabs, get, when, type Schema } from "@vidya/shared";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { dismissAllNotificationsAsync } from "expo-notifications";
import { router } from "expo-router";
import BellRing from "lucide-react-native/icons/bell-ring";
import Send from "lucide-react-native/icons/send";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshControl, StyleSheet, View } from "react-native";
import { api } from "@/api";
import { c } from "@/colors";
import { pageOf } from "@/messages";
import { may, useMe, uses } from "@/session";
import { TopBar } from "@/TopBar";
import { Box, Button, Choice, ErrorLine, Halo, Loading, Problem, Rise, Screen, T } from "@/ui";

const load = (before_id?: number) => get(api.GET("/api/v1/me/notifications", { params: { query: { before_id } } }));

export default function NotificationsScreen() {
  const { t } = useTranslation();
  const me = useMe();
  const sends = may(me, "SEND_NOTIFICATIONS") && uses(me, "NOTICES");
  const client = useQueryClient();
  const q = useInfiniteQuery({
    queryKey: ["notifications"],
    queryFn: ({ pageParam }) => load(pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => (last.rows.length === 30 ? last.rows[29]!.id : undefined),
    refetchOnMount: "always",
  });
  const all = q.data?.pages.flatMap((p) => p.rows) ?? [];
  // Families: what the school sends to all, and what is about the own child
  const tabs = circularTabs(me);
  const [child, setChild] = useState(false);
  const rows = tabs ? all.filter((r) => aboutChild(r) === child) : all;
  const newest = all[0] && !all[0].read_at ? all[0].id : 0;
  useEffect(() => {
    if (!newest) return;
    // Not important enough for an error on the screen: the next visit tries again
    get(api.PUT("/api/v1/me/notifications/seen", { body: { up_to_id: newest } }))
      .then(() => Promise.all([client.invalidateQueries({ queryKey: ["inbox"] }), dismissAllNotificationsAsync()]))
      .catch(() => undefined);
  }, [newest, client]);
  return (
    <Screen
      row={<TopBar />}
      title={t("nav.notifications")}
      refreshControl={<RefreshControl refreshing={q.isRefetching && !q.isFetchingNextPage} onRefresh={() => void q.refetch()} colors={[c.white]} progressBackgroundColor={c.ink} tintColor={c.white} />}
    >
      {sends && <Button icon={Send} text={t("notify.write")} onPress={() => router.push("/send")} />}
      {tabs && (
        <View style={s.tabs} accessibilityRole="tablist">
          <Choice text={t("homes.fromSchool")} on={!child} onPress={() => setChild(false)} />
          <Choice text={t(me.roles.includes("PARENT") ? "homes.aboutChild" : "homes.aboutMe")} on={child} onPress={() => setChild(true)} />
        </View>
      )}
      {q.isPending ? <Loading /> : !q.data ? <Problem error={q.error} retry={() => void q.refetch()} /> : rows.length === 0 ? (
        <View style={s.empty}>
          <Halo icon={BellRing} size={64} />
          <T kind="heading" style={s.center}>{t("notify.none")}</T>
          <T color={c.muted} style={s.center}>{t("notify.noneText")}</T>
          {/* The other tab can hide older ones of this kind */}
          {q.hasNextPage && <Button kind="quiet" text={t("notify.older")} busy={q.isFetchingNextPage} onPress={() => void q.fetchNextPage()} />}
        </View>
      ) : (
        <View style={s.list}>
          {rows.map((r, i) => <Rise key={r.id} at={Math.min(i, 6)}><Message r={r} /></Rise>)}
          <ErrorLine error={q.error} />
          {q.hasNextPage && <Button kind="quiet" text={t("notify.older")} busy={q.isFetchingNextPage} onPress={() => void q.fetchNextPage()} />}
        </View>
      )}
    </Screen>
  );
}

function Message({ r }: { r: Schema["InboxRow"] }) {
  const { t } = useTranslation();
  const page = pageOf(useMe(), aboutOf(r));
  return (
    <Box style={s.message}>
      <View style={s.top}>
        <T kind="strong" style={s.fill}>{r.title}</T>
        {!r.read_at && <View style={s.new}><T kind="small" color={c.white} style={s.newText}>{t("notify.new")}</T></View>}
      </View>
      <T>{r.body}</T>
      <T kind="small" color={c.muted}>{when(r.created_at)}</T>
      {page && <Button kind="quiet" text={t("notify.open")} onPress={() => router.push(page)} />}
    </Box>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  center: { textAlign: "center" },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 20 },
  list: { gap: 14 },
  tabs: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  message: { gap: 8 },
  top: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  new: { backgroundColor: c.ink, borderRadius: 12, paddingHorizontal: 10, marginTop: 2 },
  newText: { fontSize: 12, lineHeight: 22, fontWeight: "700" },
});
