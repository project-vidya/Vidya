import {
  attendanceText, classLabel, classNames, comingLessons, extraToday, get, givenThisWeek, indiaDay, weekStart, givesHomework, laterLine, localName, number, takenText, takesAttendance, teacherText, timeText, weekdayText, whyClosed, dayText,
  lessonText, type ClassCard, type Coming, type Schema,
} from "@vidya/shared";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import { api } from "./api";
import { useTime, useToday } from "./attendance";
import { useCalendar, useWeek } from "./classes";
import { c } from "./colors";
import { may, useMe, uses } from "./session";
import { Box, Button, Choice, Press, Rise, Rows, Shine, T, black } from "./ui";

type Classes = Schema["MyClasses"];
/** With more sections than this somebody first chooses the class */
const MANY = 8;

// ---- The own lessons

export const openClass = (id: number) => router.push({ pathname: "/class", params: { id } });
const takeAttendance = (section: number) => router.push({ pathname: "/attendance", params: { section } });
const giveHomework = (section: number) => router.push({ pathname: "/homework", params: { form: "1", section } });

/** So many come at once, the most a list gives */
const PAGE = 100;

/**
 * How much homework each section got this week, of what this person sees: a teacher the own sections, the office all. Newest first, so
 * one page is enough, unless the whole page is of this week: then the number is not known and stays away.
 */
export function useGiven() {
  const me = useMe();
  const today = useToday();
  const q = useQuery({
    queryKey: ["classes", "given"], queryFn: () => get(api.GET("/api/v1/homework", { params: { query: { size: PAGE } } })),
    enabled: uses(me, "ASSIGNMENTS") && may(me, "SEE_HOMEWORK"), staleTime: 5_000,
  });
  const rows = q.data?.rows;
  if (!rows) return undefined;
  const oldest = rows.at(-1);
  if (rows.length >= PAGE && oldest && indiaDay(Date.parse(oldest.created_at)) >= weekStart(today)) return undefined;
  return givenThisWeek(rows, today);
}

/** The lesson that is on or comes next, a lesson taken for somebody who is away, and the rest of today in one line. A tap opens the class. */
export function MyLessons({ classes }: { classes: ClassCard[] }) {
  const { t } = useTranslation();
  const [today, time] = [useToday(), useTime()];
  const calendar = useCalendar().data;
  const week = useWeek({}, true).data;
  const given = useGiven();
  // Without the internet there is no week, and the page says so where the classes stand
  if (!week?.periods.length) return null;
  if (!week.lessons.length && !week.covering.length) return <T color={c.muted}>{t("timetable.noneMine")}</T>;
  const closedToday = week.today === today ? week.closed_today : undefined;
  const isClosed = (on: string, section: number) =>
    on === today ? !!closedToday || !!classes.find((x) => x.section_id === section)?.closed : !!calendar?.closed.some((x) => x.on === on);
  const { first, rest } = comingLessons(week, today, time, isClosed);
  const cardOf = ({ lesson }: Coming) => classes.find((x) => x.section_id === lesson.section_id);
  // One taken for somebody else can be in a class that this teacher cannot open
  const open = (x: Coming) => (cardOf(x) ? () => openClass(x.lesson.section_id) : undefined);
  const later = first && first.on !== today;
  const extra = extraToday(rest, today);
  const others = rest.filter((x) => !extra.includes(x));
  return (
    <>
      {(!first || later) && <T kind="strong">{closedToday ? t("timetable.closed", { why: whyClosed(closedToday) }) : t("classes.nothingLeft")}</T>}
      {first && <Rise at={1}><First of={first} later={!!later} card={cardOf(first)} given={given} onPress={open(first)} /></Rise>}
      {extra.map((x) => <Rise key={`${x.period.id} ${x.lesson.section_id}`} at={2}><Extra of={x} onPress={open(x)} /></Rise>)}
      {others.length > 0 && (
        <Rise at={2}>
          <Box style={s.later}>
            <T kind="strong">{t("homes.later", { list: laterLine(others) })}</T>
            <Button kind="quiet" text={t("homes.wholeDay")} onPress={() => router.push("/timetable")} />
          </Box>
        </Rise>
      )}
    </>
  );
}

function First({ of: { on, period, lesson, now }, later, card, given, onPress }: { of: Coming; later: boolean; card?: ClassCard; given?: Map<number, number>; onPress?: () => void }) {
  const { t } = useTranslation();
  const time = `${timeText(period.starts_at)} - ${timeText(period.ends_at)}`;
  const inside = (
    <>
      <Shine />
      <View style={s.line}>
        <View style={s.sign}><T kind="small" style={s.signText}>{t(now ? "timetable.now" : "classes.next")}</T></View>
        <T kind="strong" color={c.white} style={s.fill}>{later ? `${weekdayText(on)}, ${dayText(on)}` : `${period.name}, ${time}`}</T>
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
  return (
    <View style={[black, s.first]}>
      {onPress ? <Press onPress={onPress} style={s.inside}>{inside}</Press> : <View style={s.inside} accessible>{inside}</View>}
      {/* Only for today: tomorrow's attendance cannot be taken yet */}
      {!later && <Actions card={card} given={given} dark />}
    </View>
  );
}

/** "Take attendance" for the class teacher, "Give homework" for whoever may set it there, each with how it stands. */
function Actions({ card, given, dark }: { card?: ClassCard; given?: Map<number, number>; dark?: boolean }) {
  const { t } = useTranslation();
  if (!card) return null;
  const take = takesAttendance(card);
  const give = givesHomework(card);
  if (!take && !give) return null;
  const n = given?.get(card.section_id);
  return (
    <View style={s.actions}>
      {take && <Act text={t("homes.takeAttendance")} small={takenText(card)} dark={dark} onPress={() => takeAttendance(card.section_id)} />}
      {give && <Act text={t("homes.giveHomework")} small={given ? t("homes.givenWeek", { n: number(n ?? 0) }) : undefined} dark={dark} onPress={() => giveHomework(card.section_id)} />}
    </View>
  );
}

/** A button with a line under it. White on a black card, black on a white one. */
function Act({ text, small, dark, onPress }: { text: string; small?: string; dark?: boolean; onPress: () => void }) {
  const [color, muted] = dark ? [c.ink, c.muted] : [c.white, c.line];
  return (
    <Press box={s.fill} onPress={onPress} accessibilityLabel={[text, small].filter(Boolean).join(", ")} style={[s.act, dark ? s.white : black]}>
      <T kind="strong" color={color}>{text}</T>
      {small && <T kind="small" color={muted}>{small}</T>}
    </Press>
  );
}

/** A lesson of today that this teacher takes for somebody who is away. */
function Extra({ of: { period, lesson }, onPress }: { of: Coming; onPress?: () => void }) {
  const { t } = useTranslation();
  const inside = (
    <>
      <View style={s.line}>
        <T kind="strong" style={s.fill}>{t("homes.extra")}</T>
        <View style={[black, s.tag]}><T kind="small" color={c.white} style={s.signText}>{t("homes.substitute")}</T></View>
        {onPress && <ChevronRight size={20} color={c.muted} />}
      </View>
      <T>{t("homes.extraText", {
        period: period.name, time: timeText(period.starts_at), label: classLabel(lesson), subject: localName({ name: lesson.subject, name_hi: lesson.subject_hi }), name: lesson.instead_of ?? "",
      })}</T>
    </>
  );
  return onPress ? <Press onPress={onPress} style={[s.white, s.extra]}>{inside}</Press> : <View style={[s.white, s.extra]} accessible>{inside}</View>;
}

// ---- The classes

/** Those that somebody teaches, one card each with its name in words and the same two buttons as the next lesson. The one of a class teacher is black. */
export function OwnClasses({ classes }: { classes: ClassCard[] }) {
  const { t } = useTranslation();
  const given = useGiven();
  return (
    <View style={s.cards}>
      {classes.map((x) => {
        const lead = x.class_teacher_is_me;
        const [color, muted] = lead ? [c.white, c.line] : [c.ink, c.muted];
        const lines = [x.subjects.map(localName).join(", "), lead && t("classes.youLead"), attendanceText(x)].filter((line) => typeof line === "string" && !!line);
        return (
          <View key={x.section_id} style={[s.card, lead ? black : s.white]}>
            <Press style={s.inside} accessibilityLabel={[t("classes.open", { label: classLabel(x) }), ...lines].join(", ")} onPress={() => openClass(x.section_id)}>
              <View style={s.line}>
                <T kind="heading" color={color} style={s.fill}>{t("attendance.of", { label: classLabel(x) })}</T>
                <ChevronRight size={20} color={muted} />
              </View>
              {lines.map((line, i) => <T key={i} kind="small" color={i ? muted : color}>{line}</T>)}
            </Press>
            <Actions card={x} given={given} dark={lead} />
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
  first: { borderRadius: 32, overflow: "hidden" },
  inside: { padding: 22, gap: 14 },
  big: { fontFamily: "Poppins", fontSize: 30, lineHeight: 42 },
  sign: { backgroundColor: c.white, borderRadius: 13, paddingHorizontal: 12 },
  signText: { lineHeight: 26, fontWeight: "700" },
  tag: { borderRadius: 13, paddingHorizontal: 12 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 10, paddingHorizontal: 16, paddingBottom: 16, marginTop: -6 },
  act: { minHeight: 64, borderRadius: 22, borderCurve: "continuous", paddingHorizontal: 16, paddingVertical: 10, justifyContent: "center" },
  later: { gap: 10 },
  extra: { borderRadius: 28, borderCurve: "continuous", padding: 18, gap: 8, borderWidth: 3, borderColor: c.ink },
  cards: { gap: 12 },
  card: { borderRadius: 28, borderCurve: "continuous", overflow: "hidden" },
  white: { backgroundColor: c.white, borderWidth: 1, borderColor: c.line, boxShadow: "0px 8px 24px rgba(10,12,17,0.07)" },
  // To the edges of the page
  wide: { marginHorizontal: -20, flexGrow: 0 },
  choices: { gap: 10, paddingHorizontal: 20 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 72, paddingHorizontal: 18, paddingVertical: 10 },
  name: { minWidth: 64 },
});
