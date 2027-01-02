import { Failure, dayText, get, localTitle, number } from "@vidya/shared";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Image } from "expo-image";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import { api, login, type Me, type Schema } from "@/api";
import { c } from "@/colors";
import { Who } from "@/MonthGrid";
import { server } from "@/server";
import { seesOwnRequests, useChild, useMe, worksHere } from "@/session";
import { TopBar } from "@/TopBar";
import { Box, Button, ErrorLine, Heading, Loading, Popup, Press, Problem, Screen, T, usePull } from "@/ui";

// Events of the calendar and their photos (`events.rs`). Photos are pictures of children: they come only with
// the login and stay out of the phone's lasting picture cache. The grid loads the small squares first; the
// whole photo only when one is opened.

type Row = Schema["EventRow"];
const PAGE_SIZE = 25;
const COLUMNS = 3;
const GAP = 6;

const dates = (e: Pick<Row, "from_date" | "to_date">) =>
  e.from_date === e.to_date ? dayText(e.from_date) : `${dayText(e.from_date)} – ${dayText(e.to_date)}`;

/** The address of one photo, with the login in the header. */
const source = (event: number, photo: number, small: boolean, student?: number) => {
  const query = new URLSearchParams();
  if (small) query.set("size", "small");
  if (student != null) query.set("student", String(student));
  const q = query.toString();
  return { uri: `${server}/api/v1/events/${event}/photos/${photo}${q ? `?${q}` : ""}`, headers: { authorization: `Bearer ${login.token}` } };
};

export default function Events() {
  const me = useMe();
  const staff = worksHere(me);
  const [chosen, setChosen] = useChild();
  const child = me.students.find((x) => x.id === chosen) ?? (staff ? undefined : me.students[0]);
  const { id } = useLocalSearchParams<{ id?: string }>();
  const open = id ? Number(id) : undefined;
  if (open) return <AlbumPage id={open} student={child?.id} />;
  return <EventList child={child} staff={staff} onChoose={setChosen} />;
}

function EventList({ child, staff, onChoose }: { child?: Me["students"][number]; staff: boolean; onChoose: (id?: number) => void }) {
  const { t } = useTranslation();
  const student = child?.id;
  const q = useInfiniteQuery({
    queryKey: ["events", student ?? "whole"],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => get(api.GET("/api/v1/events", { params: { query: { student, page: pageParam, size: PAGE_SIZE } } })),
    getNextPageParam: (last, _pages, page) => page * PAGE_SIZE < last.total ? page + 1 : undefined,
    refetchOnMount: "always",
  });
  const pull = usePull(q.refetch);
  const today = q.data?.pages[0]?.today ?? "";
  const rows = q.data?.pages.flatMap((p) => p.rows) ?? [];
  const coming = rows.filter((e) => e.to_date >= today);
  const past = rows.filter((e) => e.to_date < today);
  const denied = q.error instanceof Failure && ["forbidden", "module_off", "not_found", "signed_out"].includes(q.error.code);
  return (
    <Screen row={<TopBar />} title={t("events.title")} refreshControl={pull}>
      <Who child={child} whole={staff} onChoose={onChoose} />
      {q.isPending ? <Loading /> : denied || (q.isError && !q.data) ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          {rows.length === 0 && <Box><T color={c.muted}>{t("events.none")}</T></Box>}
          {coming.length > 0 && <><Heading>{t("events.coming")}</Heading>{coming.map((e) => <EventCard key={e.id} e={e} student={student} />)}</>}
          {past.length > 0 && <><Heading>{t("events.past")}</Heading>{past.map((e) => <EventCard key={e.id} e={e} student={student} />)}</>}
          {q.hasNextPage && <Button kind="quiet" text={t("app.next")} busy={q.isFetchingNextPage} onPress={() => void q.fetchNextPage()} />}
        </>
      )}
    </Screen>
  );
}

function EventCard({ e, student }: { e: Row; student?: number }) {
  const { t } = useTranslation();
  const forWhom = e.classes.map((x) => x.name).join(", ") || t("calendarPanel.wholeSchool");
  const label = `${localTitle(e)}, ${dates(e)}, ${e.photos ? t("events.photosN", { n: number(e.photos) }) : t("events.noPhotos")}`;
  return (
    <Press accessibilityRole="button" accessibilityLabel={label} onPress={() => router.push({ pathname: "/events", params: { id: String(e.id) } })}>
      <Box style={s.card}>
        {e.cover != null && login.token
          ? <Image source={source(e.id, e.cover, true, student)} cachePolicy="memory" contentFit="cover" style={s.cover} accessibilityIgnoresInvertColors />
          : <View style={[s.cover, s.noCover]} />}
        <View style={s.text}>
          <T kind="strong">{localTitle(e)}</T>
          <T kind="small" color={c.muted}>{dates(e)} · {forWhom}</T>
          <T kind="small">{e.photos ? t("events.photosN", { n: number(e.photos) }) : t("events.noPhotos")}</T>
        </View>
      </Box>
    </Press>
  );
}

function AlbumPage({ id, student }: { id: number; student?: number }) {
  const { t } = useTranslation();
  const me = useMe();
  const { width } = useWindowDimensions();
  const q = useQuery({ queryKey: ["events", "album", id, student ?? "whole"], queryFn: () => get(api.GET("/api/v1/events/{id}", { params: { path: { id }, query: { student } } })) });
  const [opened, setOpened] = useState<number>();
  const [failed, setFailed] = useState(false);
  const pull = usePull(q.refetch);
  const d = q.data;
  // The page has 20 on each side
  const side = Math.floor((width - 40 - GAP * (COLUMNS - 1)) / COLUMNS);
  const n = d && opened != null ? d.photos.findIndex((p) => p.id === opened) + 1 : 0;
  const asks = seesOwnRequests(me) && !worksHere(me);
  const askRemoval = () => {
    if (!d) return;
    const text = t("events.removeRequest", { title: localTitle(d.event), date: dates(d.event), id: opened });
    setOpened(undefined);
    router.push({ pathname: "/requests", params: { form: "new", about: text } });
  };
  return (
    <Screen row={<TopBar />} title={d ? localTitle(d.event) : t("events.title")} refreshControl={pull}>
      {q.isPending ? <Loading /> : !d ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          <T color={c.muted}>{dates(d.event)}</T>
          {d.photos.length === 0 ? <Box><T color={c.muted}>{t("events.noPhotosYet")}</T></Box> : (
            <View style={s.grid} accessibilityLabel={t("events.photosN", { n: number(d.photos.length) })}>
              {d.photos.map((p, i) => (
                <Press key={p.id} accessibilityRole="imagebutton" accessibilityLabel={t("events.photoN", { n: i + 1 })} onPress={() => { setFailed(false); setOpened(p.id); }}>
                  {login.token && <Image source={source(id, p.id, true, student)} cachePolicy="memory" contentFit="cover" style={{ width: side, height: side, borderRadius: 8, backgroundColor: c.line }} />}
                </Press>
              ))}
            </View>
          )}
          {asks && d.photos.length > 0 && <T kind="small" color={c.muted}>{t("events.askHelp")}</T>}
        </>
      )}
      <Popup open={opened != null} title={t("events.photoN", { n })} onClose={() => setOpened(undefined)}>
        {opened != null && !failed && login.token && (
          <Image
            source={source(id, opened, false, student)}
            placeholder={source(id, opened, true, student)}
            cachePolicy="none"
            contentFit="contain"
            accessibilityLabel={t("events.photoN", { n })}
            style={s.photo}
            onError={() => setFailed(true)}
          />
        )}
        {failed && <><ErrorLine error={t("error.server_error")} /><Button kind="quiet" text={t("app.retry")} onPress={() => setFailed(false)} /></>}
        {asks && <Button kind="quiet" text={t("events.askRemove")} onPress={askRemoval} />}
        <Button kind="link" text={t("app.close")} onPress={() => setOpened(undefined)} />
      </Popup>
    </Screen>
  );
}

const s = StyleSheet.create({
  card: { flexDirection: "row", alignItems: "center", gap: 12 },
  cover: { width: 64, height: 64, borderRadius: 10 },
  noCover: { borderWidth: 1, borderColor: c.line },
  text: { flex: 1, gap: 2 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: GAP },
  photo: { width: "100%", height: 420 },
});
