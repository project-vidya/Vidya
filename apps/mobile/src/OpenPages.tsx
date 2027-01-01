import { attendanceText, byDay, classLabel, get, givenText, lessonText, localName, number, teacherText } from "@vidya/shared";
import { QueryClient, QueryClientProvider, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AppState, StyleSheet, View } from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import type { Me } from "./api";
import { Year } from "./app/calendar";
import { Results } from "./app/report-card";
import { Week } from "./app/timetable";
import { useTime, useToday } from "./attendance";
import { c } from "./colors";
import { LastDay, Noted, nextPage, rowsOf } from "./homework";
import { Months } from "./Month";
import type { openView, ViewOnly } from "./openAs";
import { uses, worksHere } from "./session";
import { Box, Button, Choice, Heading, Loading, Press, Problem, Screen, T } from "./ui";

/** A private query cache for one opening. Even a saved answer on the same page of the
 * ordinary login cannot appear here. No token, child choice or data goes to storage. */
export function OpenPages({ view, name, end }: { view: ReturnType<typeof openView>; name: string; end: (expired?: boolean) => void }) {
  const [cache] = useState(() => new QueryClient({
    defaultOptions: { queries: { gcTime: 0, retry: false, networkMode: "always", refetchOnWindowFocus: "always" } },
  }));
  useEffect(() => {
    const timer = setTimeout(() => end(true), Math.max(0, view.until - Date.now()));
    const subscription = AppState.addEventListener("change", () => { if (Date.now() >= view.until) end(true); });
    return () => { clearTimeout(timer); subscription.remove(); cache.clear(); };
  }, [cache, end, view]);

  return (
    <QueryClientProvider client={cache}>
      <Session view={view} name={name} stop={() => end()} />
    </QueryClientProvider>
  );
}

type Reader = { view: ViewOnly };

function Session({ view, name, stop }: Reader & { name: string; stop: () => void }) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const q = useQuery({ queryKey: ["me"], queryFn: () => get(view.GET("/api/v1/me")) });
  const who = q.data ? q.data.name + " (" + q.data.login_id + ")" : name;
  return (
    <>
      <View style={[s.bar, { paddingTop: insets.top + 8 }]}>
        <T kind="strong" style={s.fill} color={c.white}>{t("openAs.viewing", { name: who })}</T>
        <Press style={s.stop} onPress={stop}><T kind="strong">{t("openAs.stop")}</T></Press>
      </View>
      <SafeAreaInsetsContext.Provider value={{ ...insets, top: 0 }}>
        {q.isPending ? <Loading /> : q.isError ? <Screen><Problem error={q.error} retry={() => void q.refetch()} /></Screen> : <Pages view={view} me={q.data} />}
      </SafeAreaInsetsContext.Provider>
    </>
  );
}

function Pages({ view, me }: Reader & { me: Me }) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState<number>();
  const [page, setPage] = useState<string>();
  const staff = worksHere(me);
  const [work, setWork] = useState(staff);
  const child = staff && work ? undefined : me.students.find((x) => x.id === picked) ?? me.students[0];
  const student = child?.id;
  const parts: string[] = [];
  if (student && uses(me, "EXAMS")) parts.push("results.title");
  if (student && uses(me, "ATTENDANCE")) parts.push("home.attendance");
  if (student && uses(me, "ASSIGNMENTS")) parts.push("home.homework");
  if (staff && !child) parts.push("attendance.myClasses");
  if (uses(me, "TIMETABLE") && (student || me.roles.includes("TEACHER"))) parts.push("home.timetable");
  if (uses(me, "CALENDAR")) parts.push("home.calendar");
  const current = page && parts.includes(page) ? page : parts[0];
  const top = (
    <>
      {staff && !!me.students.length && (
        <View style={s.choices} accessibilityRole="radiogroup">
          <Choice text={t("nav.staff")} on={work} onPress={() => setWork(true)} />
          <Choice text={t("role.PARENT")} on={!work} onPress={() => setWork(false)} />
        </View>
      )}
      {child && me.students.length > 1 && (
        <View style={s.choices} accessibilityRole="radiogroup">
          {me.students.map((x) => <Choice key={x.id} text={localName(x)} on={x.id === student} onPress={() => setPicked(x.id)} />)}
        </View>
      )}
      {child && <T kind="strong">{[localName(child), child.class_name && child.class_name + "-" + child.section_name].filter(Boolean).join(" · ")}</T>}
      <View style={s.choices} accessibilityRole="tablist">
        {parts.map((x) => <Choice key={x} text={t(x)} on={x === current} onPress={() => setPage(x)} />)}
      </View>
      {!current && <T>{t("openAs.empty")}</T>}
    </>
  );
  if (current === "results.title" && student) return <Results preview={view} student={student} top={top} />;
  if (current === "home.attendance" && student) return (
    <Months preview key={student} title="home.attendance" note="attendance.onlyMarked" of={student} top={top}
      load={(month) => get(view.GET("/api/v1/me/attendance", { params: { query: { student, month } } }))} first={(d) => d.year_starts_on.slice(0, 7)} />
  );
  return (
    <Screen key={current} title={current && t(current)}>
      {top}
      {current === "home.homework" && student && <Diary view={view} student={student} />}
      {current === "attendance.myClasses" && <Classes view={view} me={me} />}
      {current === "home.timetable" && <Timetable key={student} view={view} student={student} />}
      {current === "home.calendar" && <Calendar key={student} view={view} student={student} />}
    </Screen>
  );
}

function Diary({ view, student }: Reader & { student: number }) {
  const { t } = useTranslation();
  const q = useInfiniteQuery({
    queryKey: ["homework", student], initialPageParam: 1,
    queryFn: ({ pageParam }) => get(view.GET("/api/v1/me/homework", { params: { query: { student, page: pageParam } } })),
    getNextPageParam: (last, all) => nextPage(last.rows, all.map((p) => p.rows)),
  });
  if (q.isPending) return <Loading />;
  if (q.isError) return <Problem error={q.error} retry={() => void q.refetch()} />;
  const days = byDay(rowsOf(q.data.pages.map((p) => p.rows)));
  if (!days.length) return <T>{t("homework.none")}</T>;
  return (
    <>
      {days.map(({ day, rows }) => (
        <View key={day} style={s.part}>
          <Heading>{givenText(day, q.data.pages[0]!.today)}</Heading>
          {rows.map((x) => (
            <Box key={x.id}>
              <T kind="small" color={c.muted}>{localName({ name: x.subject, name_hi: x.subject_hi })} · {t("homework.by", { by: x.by })}</T>
              <T kind="heading">{x.title}</T>
              {!!x.body && <T>{x.body}</T>}
              <LastDay on={x.due_on} />
              {x.status && <Noted check={x.status} remarks={x.remarks} />}
              {x.said_done_at && !x.status && <T>{t("homework.childSaidDone")}</T>}
            </Box>
          ))}
          {q.data.pages.some((p) => p.seen.includes(day)) && <T color={c.muted}>{t("homework.seenByParent")}</T>}
        </View>
      ))}
      {q.hasNextPage && <Button kind="quiet" text={t("app.older")} busy={q.isFetchingNextPage} onPress={() => void q.fetchNextPage()} />}
    </>
  );
}

function Classes({ view, me }: Reader & { me: Me }) {
  const [today, time] = [useToday(), useTime()];
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["classes"], queryFn: () => get(view.GET("/api/v1/me/classes")) });
  if (q.isPending) return <Loading />;
  if (q.isError) return <Problem error={q.error} retry={() => void q.refetch()} />;
  if (!q.data.classes.length) return <T>{t("classes.noClass")}</T>;
  return q.data.classes.map((x) => {
    const detail = [
      x.subjects.map(localName).join(", "),
      x.class_teacher_is_me ? t("classes.youLead") : teacherText(x, me),
      attendanceText(x) ?? (x.students != null && t("classes.students", { n: number(x.students) })),
      lessonText(q.data, x, today, time),
    ].filter(Boolean);
    return (
      <Box key={x.section_id}>
        <T kind="strong">{t("attendance.of", { label: classLabel(x) })}</T>
        {detail.map((line, i) => <T key={i} color={c.muted}>{line}</T>)}
      </Box>
    );
  });
}

function Calendar({ view, student }: Reader & { student?: number }) {
  const [picked, go] = useState<string>();
  const q = useQuery({ queryKey: ["calendar", student], queryFn: () => get(view.GET("/api/v1/calendar", { params: { query: { student } } })) });
  if (q.isPending) return <Loading />;
  if (q.isError) return <Problem error={q.error} retry={() => void q.refetch()} />;
  return <Year data={q.data} whole={!student} picked={picked} go={go} />;
}

function Timetable({ view, student }: Reader & { student?: number }) {
  const [picked, pick] = useState<number>();
  const q = useQuery({ queryKey: ["timetable", student], queryFn: () => get(view.GET("/api/v1/me/timetable", { params: { query: { student } } })) });
  if (q.isPending) return <Loading />;
  if (q.isError) return <Problem error={q.error} retry={() => void q.refetch()} />;
  return <Week data={q.data} own={!student} picked={picked} pick={pick} />;
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  bar: { backgroundColor: c.ink, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 18, paddingBottom: 10 },
  stop: { backgroundColor: c.white, borderRadius: 24, minHeight: 46, justifyContent: "center", paddingHorizontal: 18 },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  part: { gap: 14 },
});
