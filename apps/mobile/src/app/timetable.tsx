import { dayPlan, dayText, dayToOpen, isFamily, isOn, localName, nextOn, startsWithChild, timeText, weekdayName, weekdayOf, weekdays, whyClosed, withCovering, type Period, type Schema, type ShownLesson } from "@vidya/shared";
import { useLocalSearchParams } from "expo-router";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useTime, useToday } from "@/attendance";
import { useWeek } from "@/classes";
import { c } from "@/colors";
import { icons } from "@/icons";
import { LessonLine } from "@/Lesson";
import { Who } from "@/MonthGrid";
import { useAs, useChild, useMe } from "@/session";
import { TopBar } from "@/TopBar";
import { Box, Choice, ErrorLine, Heading, Loading, Picture, Press, Problem, Rows, Screen, T, black, usePull } from "@/ui";

/** The week, a day at a time. A family sees the class of the child, a teacher the own lessons or a whole section. With `section` it was opened from a class. */
export default function Timetable() {
  const { t } = useTranslation();
  const me = useMe();
  const { roles, students } = me;
  const { section: asked, view } = useLocalSearchParams<{ section?: string; view?: string }>();
  const teacher = roles.includes("TEACHER");
  const both = teacher && isFamily(me);
  const [as] = useAs();
  const [teaches, setTeaches] = useState(!!asked || (teacher && !startsWithChild(me, view === "staff" ? "staff" : as)));
  const [childId, setChild] = useChild();
  const [sectionId, setSection] = useState(Number(asked) || undefined);
  /** Empty: the day that dayToOpen finds. Stays for another child or section */
  const [picked, setPicked] = useState<number>();
  const child = teaches ? undefined : (students.find((x) => x.id === childId) ?? students[0]);
  // The own week also says which sections can be chosen
  const mine = useWeek({}, teaches).data?.sections ?? [];
  const q = useWeek(teaches ? { section: sectionId } : { student: child?.id }, teaches || !!child);
  const own = teaches && !sectionId;
  // The office can open every class, and has no lessons of its own to choose
  const one = teaches && !mine.some((x) => x.section_id === sectionId) ? q.data?.sections.find((x) => x.section_id === sectionId) : undefined;
  const sections = one ? [] : mine;
  return (
    <Screen row={<TopBar />} title={one ? t("attendance.of", { label: `${one.class_name}-${one.section_name}` }) : t("home.timetable")} refreshControl={usePull(q.refetch)}>
      {both && !one && (
        <View style={s.choices} accessibilityRole="radiogroup">
          <Choice text={t("attendance.myClasses")} on={teaches} onPress={() => setTeaches(true)} />
          <Choice text={t("home.children")} on={!teaches} onPress={() => setTeaches(false)} />
        </View>
      )}
      {child && <Who child={child} onChoose={setChild} />}
      {sections.length > 0 && teaches && (
        <View style={s.choices} accessibilityRole="radiogroup">
          <Choice text={t("timetable.mine")} on={own} onPress={() => setSection(undefined)} />
          {sections.map((x) => <Choice key={x.section_id} text={`${x.class_name}-${x.section_name}`} on={x.section_id === sectionId} onPress={() => setSection(x.section_id)} />)}
        </View>
      )}
      {!teaches && !child ? <Box><T>{t("home.noChildren")}</T></Box> : q.isPending ? <Loading /> : !q.data ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          <Week data={q.data} own={own} picked={picked} pick={setPicked} />
        </>
      )}
    </Screen>
  );
}

export function Week({ data: loaded, own, picked, pick }: { data: Schema["MyTimetable"]; own: boolean; picked?: number; pick: (weekday: number) => void }) {
  const { t } = useTranslation();
  const [on, clock] = [useToday(), useTime()];
  const data = withCovering(loaded, on);
  const today = weekdayOf(on);
  // What was loaded yesterday says nothing about today
  const closed = data.today === on ? data.closed_today : null;
  const time = closed ? undefined : clock;
  const day = picked ?? dayToOpen(data, today, time);
  const plan = dayPlan(data, day, own);
  const taken = data.lessons.filter((x) => x.instead_of);
  return (
    <>
      {closed && <Box><T kind="strong">{t("timetable.closed", { why: whyClosed(closed) })}</T></Box>}
      {!data.lessons.length ? <None own={own && data.periods.length > 0} /> : (
        <>
          {taken.length > 0 && <Taken lessons={taken} periods={data.periods} today={on} pick={pick} />}
          <View style={s.days} accessibilityRole="radiogroup">
            {data.days.map((x) => <Day key={x} weekday={x} on={x === day} today={x === today} onPress={() => pick(x)} />)}
          </View>
          <View style={s.part}>
            <Heading>{day === today ? `${t("attendance.today")}, ${weekdayName(day)}` : weekdayName(day)}</Heading>
            {!plan.length ? <T>{t("timetable.noLessons")}</T> : (
              <Rows>
                {plan.map(({ period, lesson }) => {
                  const now = day === today && isOn(period, time);
                  // A new key: Android keeps square corners when a view only gets its gradient later
                  return period.is_break && !lesson ? <Break key={period.id} period={period} now={now} /> : <LessonLine key={`${period.id} ${now}`} period={period} lesson={lesson} on={nextOn(day, on)} own={own} now={now} />;
                })}
              </Rows>
            )}
          </View>
        </>
      )}
    </>
  );
}

function Day({ weekday, on, today, onPress }: { weekday: number; on: boolean; today: boolean; onPress: () => void }) {
  const { t } = useTranslation();
  const color = on ? c.white : c.ink;
  return (
    <Press
      box={s.fill} accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={onPress}
      accessibilityLabel={today ? `${weekdayName(weekday)}, ${t("attendance.today")}` : weekdayName(weekday)}
    >
      <View key={String(on)} style={[s.day, on ? black : s.quiet]}>
        <T kind="small" color={color} numberOfLines={1} adjustsFontSizeToFit style={[s.short, today && { borderColor: color }]}>{weekdays()[weekday - 1]!.name}</T>
      </View>
    </Press>
  );
}

/** What this teacher takes for others in the next days. Nobody should have to look through the week to find it. */
function Taken({ lessons, periods, today, pick }: { lessons: ShownLesson[]; periods: Period[]; today: string; pick: (weekday: number) => void }) {
  const { t } = useTranslation();
  return (
    <View style={s.part}>
      <Heading>{t("timetable.taken")}</Heading>
      <Rows>
        {lessons.map((x) => {
          const [on, period] = [nextOn(x.weekday, today), periods.find((p) => p.id === x.period_id)];
          return (
            <Press key={`${on} ${x.period_id}`} onPress={() => pick(x.weekday)} style={s.row}>
              <View style={s.fill}>
                <T kind="strong">{on === today ? t("attendance.today") : weekdayName(x.weekday)}, {dayText(on)}</T>
                <T>{[period && `${period.name} (${timeText(period.starts_at)})`, t("attendance.of", { label: `${x.class_name}-${x.section_name}` }), localName({ name: x.subject, name_hi: x.subject_hi })].filter(Boolean).join(", ")}</T>
                <T kind="small" color={c.muted}>{t("timetable.insteadOf", { name: x.instead_of })}</T>
              </View>
              <ChevronRight size={20} color={c.muted} />
            </Press>
          );
        })}
      </Rows>
    </View>
  );
}

/** A thin line: nobody has a lesson then */
function Break({ period, now }: { period: Period; now: boolean }) {
  const { t } = useTranslation();
  const color = now ? c.ink : c.muted;
  return (
    <View style={s.break} accessible>
      <T kind="small" color={color} style={s.time}>{timeText(period.starts_at)}</T>
      <T kind="small" color={color} style={[s.shrink, now && s.start]}>{now ? `${period.name}, ${t("timetable.now")}` : period.name}</T>
      <View style={[s.line, { backgroundColor: now ? c.ink : c.line }]} />
    </View>
  );
}

/** `own`: the school has a timetable, only this teacher is not in it. */
function None({ own }: { own: boolean }) {
  const { t } = useTranslation();
  return (
    <View style={s.empty}>
      <Picture of={icons.timetable} style={s.big} />
      <T kind="heading" style={s.center}>{t(own ? "timetable.noneMine" : "timetable.none")}</T>
      {!own && <T color={c.muted} style={s.center}>{t("timetable.noneText")}</T>}
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  shrink: { flexShrink: 1 },
  center: { textAlign: "center" },
  part: { gap: 14 },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  // All seven fit into one line
  days: { flexDirection: "row", gap: 6 },
  day: { minHeight: 52, borderRadius: 18, borderCurve: "continuous", paddingHorizontal: 2, alignItems: "center", justifyContent: "center" },
  quiet: { backgroundColor: c.white, borderWidth: 1, borderColor: c.line },
  // The line under today, as in the calendar
  short: { fontWeight: "600", borderBottomWidth: 2.5, borderColor: "transparent" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 68, marginHorizontal: 8, paddingHorizontal: 12, paddingVertical: 8 },
  now: { borderRadius: 22 },
  taken: { borderRadius: 22, borderCurve: "continuous", borderWidth: 3, borderColor: c.ink },
  time: { width: 72 },
  start: { fontWeight: "600" },
  sign: { backgroundColor: c.white, borderRadius: 12, paddingHorizontal: 10 },
  signText: { fontSize: 13, lineHeight: 24, fontWeight: "700" },
  break: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 36, marginHorizontal: 20 },
  line: { flex: 1, height: 1.5, minWidth: 20 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 20 },
  big: { width: 96, height: 96 },
});
