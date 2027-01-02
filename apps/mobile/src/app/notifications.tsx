import { aboutChild, aboutOf, circularTabs, get, localName, number, when, type Schema } from "@vidya/shared";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dismissNotificationAsync, getPresentedNotificationsAsync } from "expo-notifications";
import { router, useLocalSearchParams } from "expo-router";
import BellRing from "lucide-react-native/icons/bell-ring";
import Send from "lucide-react-native/icons/send";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { api } from "@/api";
import { c } from "@/colors";
import { chooseChild, messageQuery, pageOf } from "@/messages";
import { may, useChild, useMe, uses } from "@/session";
import { TopBar } from "@/TopBar";
import { Box, Button, Choice, ErrorLine, Halo, Loading, Popup, Problem, Rise, Screen, T } from "@/ui";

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
  const { delivery } = useLocalSearchParams<{ delivery?: string }>();
  const [, setChildId] = useChild();
  const selected = all.find((r) => String(r.id) === delivery);
  const close = () => router.setParams({ delivery: undefined });
  const unseen = q.data?.pages[0]?.unseen ?? 0;
  const newest = all[0]?.id;
  // This API acknowledges both tabs and every older page. Never run it just for opening the inbox.
  const seen = useMutation({
    mutationFn: (id: number) => get(api.PUT("/api/v1/me/notifications/seen", { body: { up_to_id: id } })),
    onSuccess: async (_, id) => {
      // Keep bus reminders and any messages that arrived after this tap.
      void getPresentedNotificationsAsync().then((items) => Promise.all(items.map(({ request }) =>
        /^\d+$/.test(request.identifier) && Number(request.identifier) <= id ? dismissNotificationAsync(request.identifier) : undefined,
      ))).catch(() => undefined);
      await Promise.all(["notifications", "inbox"].map((key) => client.invalidateQueries({ queryKey: [key] })));
    },
  });
  const open = (r: Schema["InboxRow"], student?: number) => {
    const about = aboutOf(r);
    const page = pageOf(me, about);
    if (!page) return;
    if (student === undefined && chooseChild(me, about)) return router.setParams({ delivery: String(r.id) });
    if (student !== undefined) {
      close();
      setChildId(student);
    }
    void client.invalidateQueries({ queryKey: [messageQuery(about)] });
    router.push(page);
  };
  return (
    <Screen
      row={<TopBar />}
      title={t("nav.notifications")}
      refreshControl={<RefreshControl refreshing={q.isRefetching && !q.isFetchingNextPage} onRefresh={() => void q.refetch()} colors={[c.white]} progressBackgroundColor={c.ink} tintColor={c.white} />}
    >
      {sends && <Button icon={Send} text={t("notify.write")} onPress={() => router.push("/send")} />}
      {delivery && !selected && q.data && (
        <Box>
          <T>{t(q.isFetching ? "app.loading" : q.hasNextPage ? "notify.moreMayFollow" : "notify.notHere")}</T>
          {q.hasNextPage && <Button kind="quiet" text={t("notify.older")} busy={q.isFetching} onPress={() => void q.fetchNextPage()} />}
          <Button kind="link" text={t("app.close")} onPress={close} />
        </Box>
      )}
      {selected && chooseChild(me, aboutOf(selected)) && pageOf(me, aboutOf(selected)) && (
        <Popup open bounded title={t("notify.chooseChild")} onClose={close}>
          <ScrollView contentContainerStyle={s.list}>
            <T kind="strong">{selected.title}</T>
            <T>{selected.body}</T>
            {me.students.map((st) => <Button key={st.id} kind="quiet" text={localName(st)} onPress={() => open(selected, st.id)} />)}
          </ScrollView>
          <Button kind="link" text={t("app.cancel")} onPress={close} />
        </Popup>
      )}
      {newest !== undefined && unseen > 0 && (
        <View>
          <Button kind="link" text={t("notify.readAll", { n: number(unseen) })} busy={seen.isPending} onPress={() => seen.mutate(newest)} />
          <T kind="small" color={c.muted} style={s.center}>{t(tabs ? "notify.readScope" : "notify.readOlder")}</T>
          <ErrorLine error={seen.error} />
        </View>
      )}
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
          <T color={c.muted} style={s.center}>{t(q.hasNextPage ? "notify.moreMayFollow" : "notify.noneText")}</T>
          <ErrorLine error={q.error} />
          {/* The other tab can hide older ones of this kind */}
          {q.hasNextPage && <Button kind="quiet" text={t("notify.older")} busy={q.isFetchingNextPage} onPress={() => void q.fetchNextPage()} />}
        </View>
      ) : (
        <View style={s.list}>
          {rows.map((r, i) => <Rise key={r.id} at={Math.min(i, 6)}><Message r={r} onOpen={() => open(r)} /></Rise>)}
          <ErrorLine error={q.error} />
          {q.hasNextPage && <Button kind="quiet" text={t("notify.older")} busy={q.isFetchingNextPage} onPress={() => void q.fetchNextPage()} />}
        </View>
      )}
    </Screen>
  );
}

function Message({ r, onOpen }: { r: Schema["InboxRow"]; onOpen: () => void }) {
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
      {page && <Button kind="quiet" text={t("notify.open")} onPress={onOpen} />}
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
