import { Failure, dayText, get, localName, rupees, marksText, newCirculars, subjectName, testsComing, todayHomework, todayMark, weekdayText, whyClosed, type SubjectToday } from "@vidya/shared";
import { useQuery } from "@tanstack/react-query";
import { router, type Href } from "expo-router";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import { loadInbox } from "./alerts";
import { api, type Me } from "./api";
import { useToday } from "./attendance";
import { useWeek } from "./classes";
import { c } from "./colors";
import { Avatar } from "./Photo";
import { seesAttendance, seesFees, seesHomework, seesResults, seesTimetable, useChild, useMe } from "./session";
import { Choice, Press, Shine, T, black } from "./ui";

const loadMonth = (student: number) => get(api.GET("/api/v1/me/attendance", { params: { query: { student } } }));
const loadTests = (student: number) => get(api.GET("/api/v1/me/class-tests", { params: { query: { student } } }));
const loadFees = (student: number) => get(api.GET("/api/v1/me/fees", { params: { query: { student } } })).catch((e: unknown) => {
  if (e instanceof Failure && (e.code === "module_off" || e.code === "not_found")) return null;
  throw e;
});
const loadHomework = (student: number) => get(api.GET("/api/v1/me/homework", { params: { query: { student, page: 1 } } }));

/** The child a family looks at now. Every page of a child follows it. */
export function useChosenChild(): Me["students"][number] | undefined {
  const { students } = useMe();
  const [chosen] = useChild();
  return students.find((x) => x.id === chosen) ?? students[0];
}

/** With two children or more: which one home and every other page show. */
export function ChildSwitch() {
  const { students } = useMe();
  const [, setChild] = useChild();
  const child = useChosenChild();
  if (students.length < 2) return null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.wide} contentContainerStyle={s.choices} accessibilityRole="radiogroup">
      {students.map((x) => <Choice key={x.id} text={localName(x)} on={x.id === child?.id} onPress={() => setChild(x.id)} />)}
    </ScrollView>
  );
}

/** Today for the chosen child: the mark, the homework of each subject of the day, and new circulars. Each line opens its page. */
export function Today() {
  const { t } = useTranslation();
  const me = useMe();
  const child = useChosenChild();
  const today = useToday();
  const id = child?.id ?? 0;
  const marks = seesAttendance(me);
  const homework = seesHomework(me);
  const month = useQuery({ queryKey: ["today", "month", id], queryFn: () => loadMonth(id), enabled: !!child && marks });
  const week = useWeek({ student: id }, !!child && seesTimetable(me));
  const given = useQuery({ queryKey: ["today", "homework", id], queryFn: () => loadHomework(id), enabled: !!child && homework });
  const results = seesResults(me);
  const tests = useQuery({ queryKey: ["results", "tests", id], queryFn: () => loadTests(id), enabled: !!child && results });
  const fees = useQuery({ queryKey: ["fees", "mine", id], queryFn: () => loadFees(id), enabled: !!child && seesFees(me) });
  // The same as the bell above
  const inbox = useQuery({ queryKey: ["inbox"], queryFn: loadInbox, refetchInterval: 30_000 });
  if (!child) return null;
  const mark = month.data && todayMark(month.data, today);
  const closed = week.data?.today === today ? week.data.closed_today : undefined;
  const subjects = homework && given.data ? todayHomework(week.data ?? { periods: [], lessons: [] }, given.data.rows.rows, today) : [];
  const fresh = inbox.data && newCirculars(inbox.data);
  const coming = tests.data ? testsComing(tests.data.coming, today) : [];
  const markText = mark && "mark" in mark ? t(`attendance.mark.${mark.mark}`)
    : mark && "closed" in mark ? t("homes.noSchool", { why: whyClosed(mark.closed) })
    : closed ? t("homes.noSchool", { why: whyClosed(closed) })
    : month.data ? t("homes.notMarked") : undefined;
  return (
    <View style={[black, s.card]}>
      <Shine />
      <View style={s.top}>
        <T kind="heading" color={c.white} style={s.grow}>{t("homes.today", { day: weekdayText(today) })}</T>
        {child.photo != null && <Avatar whose={{ kind: "student", id: child.id }} photo={child.photo} name={child.name} size={44} />}
      </View>
      {marks && markText && <Line title={t("home.attendance")} to="/attendance">{<T kind="strong" color={c.white}>{markText}</T>}</Line>}
      {homework && given.data && (
        <Line title={t("home.homework")} to="/homework">
          {subjects.length ? subjects.map((x) => <Subject key={x.subject.name} of={x} />) : <T color={c.white}>{t("homes.noLessons")}</T>}
        </Line>
      )}
      {results && tests.data && (
        <Line title={t("results.todayTests")} to={{ pathname: "/report-card", params: { tab: "tests" } }}>
          {coming.length ? coming.map((x, i) => (
            <T key={i} color={c.white}>{t("results.testOn", { subject: localName({ name: x.subject, name_hi: x.subject_hi }), day: dayText(x.held_on), topic: x.topic, max: marksText(x.max_marks) })}</T>
          )) : <T color={c.line}>{t("results.noTestsComing")}</T>}
        </Line>
      )}
      {fees.data && (
        <Line title={t("home.fees")} to="/fees">
          <T kind="strong" color={c.white}>
            {fees.data.to_pay.now <= 0
              ? t("fees.nothingToPay")
              : fees.data.to_pay.last_day
                ? t(fees.data.to_pay.late ? "fees.dueLate" : "fees.dueOn", { amount: rupees(fees.data.to_pay.now), date: dayText(fees.data.to_pay.last_day) })
                : t("fees.toPayNow", { amount: rupees(fees.data.to_pay.now) })}
          </T>
        </Line>
      )}
      {inbox.data && (
        <Line title={t("home.notices")} to="/notifications">
          <T color={c.white} numberOfLines={2}>{fresh ? t("homes.circulars", { n: fresh.n, title: fresh.latest ?? "" }) : t("homes.noCirculars")}</T>
        </Line>
      )}
    </View>
  );
}

function Subject({ of: x }: { of: SubjectToday }) {
  const { t } = useTranslation();
  return (
    <View style={s.subject}>
      <T kind="strong" color={c.white} style={s.name} numberOfLines={1}>{subjectName(x)}</T>
      <T color={x.titles.length ? c.white : c.line} style={s.fill}>{x.titles.length ? x.titles.join(", ") : t("homes.noHomework")}</T>
    </View>
  );
}

function Line({ title, to, children }: { title: string; to: Href; children: ReactNode }) {
  return (
    <Press onPress={() => router.push(to)} style={s.line} accessibilityLabel={title}>
      <View style={s.fill}>
        <T kind="small" color={c.line}>{title}</T>
        {children}
      </View>
      <ChevronRight size={20} color={c.line} />
    </Press>
  );
}

const s = StyleSheet.create({
  top: { flexDirection: "row", alignItems: "center", gap: 12 },
  grow: { flex: 1 },
  fill: { flex: 1 },
  card: { borderRadius: 32, padding: 22, gap: 6, overflow: "hidden" },
  line: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingVertical: 8, borderTopWidth: 1, borderTopColor: "rgba(255,255,255,0.14)" },
  subject: { flexDirection: "row", gap: 10 },
  name: { minWidth: 92, maxWidth: "45%" },
  // To the edges of the page
  wide: { marginHorizontal: -20, flexGrow: 0 },
  choices: { gap: 10, paddingHorizontal: 20 },
});
