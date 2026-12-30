import { attendanceText, classLabel, classNames, comingLessons, dayText, lessonText, localName, number, teacherText, timeText, weekdayText, whyClosed, type ClassCard, type Coming, type Schema } from "@vidya/shared";
import { router } from "expo-router";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import { useTime, useToday } from "./attendance";
import { useCalendar, useWeek } from "./classes";
import { c } from "./colors";
import { LessonLine } from "./Lesson";
import { useMe } from "./session";
import { Choice, Heading, Press, Rise, Rows, Shine, T, black } from "./ui";

type Classes = Schema["MyClasses"];
/** With more sections than this somebody first chooses the class */
const MANY = 8;

export const openClass = (id: number) => router.push({ pathname: "/class", params: { id } });

// ---- The own lessons

/** The lesson that is on or comes next, then what is left of today. A tap opens the class. */
export function MyLessons({ classes }: { classes: ClassCard[] }) {
  const { t } = useTranslation();
  const [today, time] = [useToday(), useTime()];
  const calendar = useCalendar().data;
  const week = useWeek({}, true).data;
  // Without the internet there is no week, and the page says so where the classes stand
  if (!week?.periods.length) return null;
  if (!week.lessons.length && !week.covering.length) return <T color={c.muted}>{t("timetable.noneMine")}</T>;
  const closedToday = week.today === today ? week.closed_today : undefined;
  const isClosed = (on: string, section: number) =>
    on === today ? !!closedToday || !!classes.find((x) => x.section_id === section)?.closed : !!calendar?.closed.some((x) => x.on === on);
  const { first, rest } = comingLessons(week, today, time, isClosed);
  // One taken for somebody else can be in a class that this teacher cannot open
  const open = ({ lesson }: Coming) => (classes.some((x) => x.section_id === lesson.section_id) ? () => openClass(lesson.section_id) : undefined);
  const later = first && first.on !== today;
  return (
    <>
      {(!first || later) && <T kind="strong">{closedToday ? t("timetable.closed", { why: whyClosed(closedToday) }) : t("classes.nothingLeft")}</T>}
      {first && <Rise at={1}><First of={first} later={!!later} onPress={open(first)} /></Rise>}
      {rest.length > 0 && (
        <Rise at={2} style={s.part}>
          <Heading>{t("classes.rest")}</Heading>
          <Rows>{rest.map((x) => <LessonLine key={`${x.period.id} ${x.lesson.section_id}`} period={x.period} lesson={x.lesson} on={x.on} own now={false} today onPress={open(x)} />)}</Rows>
        </Rise>
      )}
    </>
  );
}

function First({ of: { on, period, lesson, now }, later, onPress }: { of: Coming; later: boolean; onPress?: () => void }) {
  const { t } = useTranslation();
  const time = `${timeText(period.starts_at)} - ${timeText(period.ends_at)}`;
  const inside = (
    <>
      <Shine />
      <View style={s.line}>
        <View style={s.sign}><T kind="small" style={s.signText}>{t(now ? "timetable.now" : "classes.next")}</T></View>
        <T kind="strong" color={c.white} style={s.fill}>{later ? `${weekdayText(on)}, ${dayText(on)}` : time}</T>
        {onPress && <ChevronRight size={24} color={c.white} />}
      </View>
      <View>
        <T kind="title" color={c.white} style={s.big}>{t("attendance.of", { label: classLabel(lesson) })}</T>
        <T color={c.white}>{[localName({ name: lesson.subject, name_hi: lesson.subject_hi }), lesson.room && t("timetable.room", { room: lesson.room })].filter(Boolean).join(", ")}</T>
        {later && <T color={c.white}>{time}</T>}
        {lesson.instead_of && <T kind="strong" color={c.white}>{t("timetable.insteadOf", { name: lesson.instead_of })}</T>}
      </View>
    </>
  );
  return onPress ? <Press onPress={onPress} style={[black, s.first]}>{inside}</Press> : <View style={[black, s.first]} accessible>{inside}</View>;
}

// ---- The classes

/** Those that somebody teaches, two in a line. The one of a class teacher is black. */
export function OwnClasses({ classes }: { classes: ClassCard[] }) {
  const { t } = useTranslation();
  return (
    <View style={s.cards}>
      {classes.map((x) => {
        const lead = x.class_teacher_is_me;
        const [color, muted] = lead ? [c.white, c.line] : [c.ink, c.muted];
        const lines = [x.subjects.map(localName).join(", "), lead && t("classes.youLead"), attendanceText(x)].filter(Boolean);
        return (
          <View key={x.section_id} style={s.half}>
            <Press box={s.fill} style={[s.card, lead ? black : s.white]} accessibilityLabel={[t("classes.open", { label: classLabel(x) }), ...lines].join(", ")} onPress={() => openClass(x.section_id)}>
              <View style={s.line}>
                <T kind="number" color={color} style={[s.fill, s.label]} numberOfLines={1} adjustsFontSizeToFit>{classLabel(x)}</T>
                <ChevronRight size={20} color={muted} />
              </View>
              {lines.map((line, i) => <T key={i} kind="small" color={i ? muted : color}>{line}</T>)}
            </Press>
          </View>
        );
      })}
    </View>
  );
}

/** All classes of the school, one in a line: attendance, the lesson that is on, and the class teacher. */
export function AllClasses({ data, classes }: { data: Classes; classes: ClassCard[] }) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState<string>();
  const names = classNames(classes);
  const choose = classes.length > MANY && names.length > 1;
  const name = choose && chosen && names.includes(chosen) ? chosen : undefined;
  return (
    <>
      {choose && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.wide} contentContainerStyle={s.choices} accessibilityRole="radiogroup">
          <Choice text={t("app.all")} on={!name} onPress={() => setChosen(undefined)} />
          {names.map((x) => <Choice key={x} text={x} on={x === name} onPress={() => setChosen(x)} />)}
        </ScrollView>
      )}
      <Rows>{classes.filter((x) => !name || x.class_name === name).map((x) => <ClassLine key={x.section_id} card={x} data={data} />)}</Rows>
    </>
  );
}

function ClassLine({ card: x, data }: { card: ClassCard; data: Classes }) {
  const { t } = useTranslation();
  const [on, time] = [useToday(), useTime()];
  const me = useMe();
  const lines = [
    attendanceText(x) ?? (x.students != null && t("classes.students", { n: number(x.students) })), lessonText(data, x, on, time), teacherText(x, me),
  ].filter((line) => typeof line === "string");
  return (
    <Press onPress={() => openClass(x.section_id)} accessibilityLabel={[t("classes.open", { label: classLabel(x) }), ...lines].join(", ")} style={s.row}>
      <T kind="heading" style={s.name}>{classLabel(x)}</T>
      <View style={s.fill}>
        {lines.map((line, i) => <T key={i} kind={i ? "small" : "strong"} color={i ? c.muted : c.ink}>{line}</T>)}
      </View>
      <ChevronRight size={20} color={c.muted} />
    </Press>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  part: { gap: 14 },
  line: { flexDirection: "row", alignItems: "center", gap: 12 },
  first: { borderRadius: 32, padding: 22, gap: 14, overflow: "hidden" },
  big: { fontFamily: "Poppins", fontSize: 30, lineHeight: 42 },
  sign: { backgroundColor: c.white, borderRadius: 13, paddingHorizontal: 12 },
  signText: { lineHeight: 26, fontWeight: "700" },
  cards: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  // Two in a line, and the last one is not wider than the others
  half: { width: "48%", flexGrow: 1, maxWidth: "50%" },
  card: { flexGrow: 1, minHeight: 118, borderRadius: 28, borderCurve: "continuous", padding: 18, gap: 2 },
  white: { backgroundColor: c.white, borderWidth: 1, borderColor: c.line, boxShadow: "0px 8px 24px rgba(10,12,17,0.07)" },
  label: { fontSize: 26, lineHeight: 36 },
  // To the edges of the page
  wide: { marginHorizontal: -20, flexGrow: 0 },
  choices: { gap: 10, paddingHorizontal: 20 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 72, paddingHorizontal: 18, paddingVertical: 10 },
  name: { minWidth: 64 },
});
