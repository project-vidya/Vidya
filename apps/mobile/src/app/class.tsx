import { attendanceText, classLabel, dayText, dueText, get, lessonText, localName, localTitle, number, opens, teacherText, when, whyClosed, type ActivityRow, type ClassCard, type Schema } from "@vidya/shared";
import { useQuery } from "@tanstack/react-query";
import { router, useLocalSearchParams, type Href } from "expo-router";
import BookOpen from "lucide-react-native/icons/book-open";
import CalendarCheck from "lucide-react-native/icons/calendar-check";
import CalendarDays from "lucide-react-native/icons/calendar-days";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import type { LucideIcon } from "lucide-react-native";
import MessageSquare from "lucide-react-native/icons/message-square";
import Phone from "lucide-react-native/icons/phone";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, Pressable, StyleSheet, View } from "react-native";
import { api } from "@/api";
import { useTime, useToday } from "@/attendance";
import { useClasses, useFeed, useFreshClasses } from "@/classes";
import { c } from "@/colors";
import { Body } from "@/homework";
import { icons } from "@/icons";
import { Children } from "@/Section";
import { may, useMe, uses } from "@/session";
import { Avatar } from "@/Photo";
import { TopBar } from "@/TopBar";
import { Button, ErrorLine, Heading, Loading, Picture, Popup, Press, Problem, Rise, Rows, Screen, Shine, T, Tile, black, usePull } from "@/ui";

/** The page of one class: everything somebody may do there, and what happened. With `view=students` its list of students. */
export default function Class() {
  const { t } = useTranslation();
  const { id, view } = useLocalSearchParams<{ id: string; view?: string }>();
  const q = useClasses();
  useFreshClasses();
  const pull = usePull(q.refetch);
  const card = q.data?.classes.find((x) => x.section_id === Number(id));
  if (card && view === "students" && opens(card, "STUDENTS")) return <Students key={id} card={card} />;
  if (card) return <One key={id} card={card} data={q.data!} />;
  return (
    <Screen row={<TopBar />} refreshControl={pull}>
      {q.isPending ? <Loading /> : !q.data ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <View style={s.empty}>
          <Picture of={icons.students} style={s.picture} />
          <T kind="heading" style={s.center}>{t("classes.gone")}</T>
          <T color={c.muted} style={s.center}>{t("classes.goneText")}</T>
        </View>
      )}
    </Screen>
  );
}

function One({ card, data }: { card: ClassCard; data: Schema["MyClasses"] }) {
  const { t } = useTranslation();
  const me = useMe();
  const id = card.section_id;
  const feed = useFeed(id);
  const classes = useClasses();
  const attendance = attendanceText(card);
  const lesson = lessonText(data, card, useToday(), useTime());
  const tiles = ([
    [opens(card, "ATTENDANCE"), icons.attendance, "home.attendance", { pathname: "/attendance", params: { section: id } }],
    [opens(card, "LEAVE"), icons.leave, "home.leave", { pathname: "/student-leave", params: { view: "staff", section_id: id } }],
    [opens(card, "ASSIGNMENTS"), icons.homework, "home.homework", { pathname: "/homework", params: { section: id } }],
    [opens(card, "STUDENTS"), icons.students, "classes.list", { pathname: "/class", params: { id, view: "students" } }],
    [opens(card, "TIMETABLE"), icons.timetable, "home.timetable", { pathname: "/timetable", params: { section: id } }],
    [opens(card, "CLASS_TESTS"), icons.results, "classTests.title", { pathname: "/class-tests", params: { section: id } }],
    [opens(card, "TERM_MARKS"), icons.results, "termMarks.title", { pathname: "/term-marks", params: { section: id } }],
    [opens(card, "PTM"), icons.meetings, "home.meetings", { pathname: "/ptm", params: { section: id } }],
    [may(me, "SEND_NOTIFICATIONS") && uses(me, "NOTICES"), icons.send, "classes.message", { pathname: "/send", params: { section: id } }],
  ] satisfies [boolean, number, string, Href][]).filter(([show]) => show);
  const facts = [
    lesson, card.closed && t("timetable.closed", { why: whyClosed(card.closed) }),
    card.class_teacher_is_me ? t("classes.youLead") : teacherText(card, me),
    !!card.subjects.length && card.subjects.map(localName).join(", "),
  ].filter((x) => typeof x === "string");
  return (
    <Screen row={<TopBar />} title={t("attendance.of", { label: classLabel(card) })} refreshControl={usePull(() => Promise.all([classes.refetch(), feed.refetch()]))}>
      <View style={[black, s.head]}>
        <Shine />
        <View style={s.numbers}>
          {card.students != null && <T kind="number" color={c.white}>{t("classes.students", { n: number(card.students) })}</T>}
          {attendance && (card.attendance?.saved || !card.closed) && <T kind="strong" color={c.white}>{attendance}</T>}
        </View>
        <View>{facts.map((x, i) => <T key={i} color={c.white}>{x}</T>)}</View>
      </View>
      {tiles.length > 0 && (
        <Rise style={s.tiles}>
          {tiles.map(([, icon, text, to], i) => <Tile key={text} icon={icon} text={t(text)} big={i < 2 && tiles.length > 2} onPress={() => router.push(to)} />)}
        </Rise>
      )}
      <View style={s.part}>
        <Heading>{t("classes.feed.title")}</Heading>
        <Feed q={feed} section={id} seesAttendance={opens(card, "ATTENDANCE")} />
      </View>
    </Screen>
  );
}

// ---- What happened

function Feed({ q, section, seesAttendance }: { q: ReturnType<typeof useFeed>; section: number; seesAttendance: boolean }) {
  const { t } = useTranslation();
  if (q.isPending) return <Loading />;
  if (!q.data) return <Problem error={q.error} retry={() => void q.refetch()} />;
  // A new one pushes others on to the next page, where they come a second time
  const rows = [...new Map(q.data.pages.flatMap((p) => p.rows).map((r) => [r.key, r])).values()];
  return (
    <>
      <ErrorLine error={q.error} />
      {rows.length ? <Rows>{rows.map((r) => <Happened key={r.key} row={r} section={section} seesAttendance={seesAttendance} />)}</Rows> : (
        <View>
          <T kind="strong">{t("classes.feed.none")}</T>
          <T color={c.muted}>{t("classes.feed.noneText")}</T>
        </View>
      )}
      {q.hasNextPage && <Button kind="quiet" text={t("app.older")} busy={q.isFetchingNextPage} onPress={() => void q.fetchNextPage()} />}
    </>
  );
}

function Happened({ row: { at, what }, section, seesAttendance }: { row: ActivityRow; section: number; seesAttendance: boolean }) {
  const { t } = useTranslation();
  const today = useToday();
  switch (what.kind) {
    case "ASSIGNMENT":
      return (
        <Item icon={BookOpen} head={t("classes.feed.ASSIGNMENT")} title={what.title} at={t("classes.feed.by", { by: what.by, at: when(at) })} to={{ pathname: "/homework", params: { id: what.id } }}>
          <T kind="small">{localName({ name: what.subject, name_hi: what.subject_hi })}. {t("homework.due", { day: dueText(what.due_on, today) })}</T>
        </Item>
      );
    case "ATTENDANCE":
      return (
        <Item
          icon={CalendarCheck} head={t(what.corrected ? "classes.feed.corrected" : "classes.feed.ATTENDANCE", { day: dayText(what.on) })} at={t("classes.feed.by", { by: what.by, at: when(at) })}
          title={what.counts.absent ? t("classes.absent", { n: number(what.counts.absent) }) : t("classes.nobodyAbsent")}
          to={seesAttendance ? { pathname: "/attendance", params: { section, on: what.on } } : undefined}
        />
      );
    case "MESSAGE":
      return <Item icon={MessageSquare} head={t("classes.feed.MESSAGE")} title={what.title} at={when(at)}><Body text={what.body} fold /></Item>;
    case "CALENDAR":
      return (
        <Item icon={CalendarDays} head={t(`classes.feed.${what.entry}`)} title={localTitle(what)} at={when(at)} to="/calendar">
          <T kind="small">{what.from_date === what.to_date ? dayText(what.from_date) : t("calendar.fromTo", { from: dayText(what.from_date), to: dayText(what.to_date) })}</T>
        </Item>
      );
  }
}

function Item({ icon: Icon, head, title, at, to, children }: { icon: LucideIcon; head: string; title: string; at: string; to?: Href; children?: React.ReactNode }) {
  const inside = (
    <>
      <View style={[black, s.icon]}><Icon size={19} color={c.white} /></View>
      <View style={s.fill}>
        <T kind="small" color={c.muted}>{head}</T>
        <T kind="strong">{title}</T>
        {children}
        <T kind="small" color={c.muted}>{at}</T>
      </View>
      {to && <ChevronRight size={20} color={c.muted} style={s.middle} />}
    </>
  );
  return to ? <Press onPress={() => router.push(to)} style={s.item}>{inside}</Press> : <View style={s.item}>{inside}</View>;
}

// ---- The students

type Student = Schema["StudentRow"];
/** The most the server gives at once */
const AT_ONCE = 100;

async function loadStudents(section_id: number) {
  const all: Student[] = [];
  for (let page = 1; ; page++) {
    const { rows, total } = await get(api.GET("/api/v1/students", { params: { query: { section_id, page, size: AT_ONCE } } }));
    all.push(...rows);
    if (!rows.length || all.length >= total) return all;
  }
}

/** By roll number. A tap shows the parents, with a phone number only for those who may see it. */
function Students({ card }: { card: ClassCard }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["classes", "students", card.section_id], queryFn: () => loadStudents(card.section_id) });
  const [more, setMore] = useState<Student>();
  // Whoever has no number yet comes last
  const rows = [...(q.data ?? [])].sort((a, b) => (a.roll_no ?? Infinity) - (b.roll_no ?? Infinity) || 0);
  return (
    <Screen row={<TopBar />} title={t("attendance.of", { label: classLabel(card) })} refreshControl={usePull(q.refetch)}>
      <Heading>{t("classes.students", { n: number(q.data?.length ?? card.students ?? 0) })}</Heading>
      {q.isPending ? <Loading /> : !q.data ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          {!rows.length && <T>{t("classes.noStudents")}</T>}
          <Children>
            {rows.map((x) => (
              <Pressable key={x.id} accessibilityRole="button" onPress={() => setMore(x)} style={s.student}>
                <T kind="strong" style={s.roll}>{x.roll_no ?? ""}</T>
                {x.photo != null && <Avatar whose={{ kind: "student", id: x.id }} photo={x.photo} name={x.name} />}
                <View style={s.fill}>
                  <T kind="strong">{localName(x)}</T>
                  <T kind="small" color={c.muted}>{x.student_id}</T>
                </View>
                <ChevronRight size={20} color={c.muted} />
              </Pressable>
            ))}
          </Children>
        </>
      )}
      <Popup open={!!more} title={more ? localName(more) : ""} onClose={() => setMore(undefined)}>
        {more?.photo != null && <Avatar whose={{ kind: "student", id: more.id }} photo={more.photo} name={more.name} size={96} />}
        <T kind="small" color={c.muted}>{t("people.studentId")}: {more?.student_id}</T>
        {more?.parents.map((p, i) => (
          <View key={i} style={s.parent}>
            <T kind="strong">{p.name}, {t(`relation.${p.relation}`)}</T>
            {p.phone && <Button kind="quiet" icon={Phone} text={p.phone} onPress={() => void Linking.openURL(`tel:${p.phone!.replace(/[^\d+]/g, "")}`).catch(() => undefined)} />}
          </View>
        ))}
        <Button text={t("app.done")} onPress={() => setMore(undefined)} />
      </Popup>
    </Screen>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  center: { textAlign: "center" },
  middle: { alignSelf: "center" },
  part: { gap: 14 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 20 },
  picture: { width: 96, height: 96 },
  head: { borderRadius: 32, padding: 22, gap: 10, overflow: "hidden" },
  numbers: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 20 },
  tiles: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  item: { flexDirection: "row", gap: 14, paddingHorizontal: 16, paddingVertical: 12 },
  icon: { width: 36, height: 36, borderRadius: 12, borderCurve: "continuous", alignItems: "center", justifyContent: "center", marginTop: 3 },
  // No light or shadow here, there can be 80 of them
  student: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 62, paddingHorizontal: 14, paddingVertical: 6, borderRadius: 22, borderCurve: "continuous", borderWidth: 1.5, borderColor: c.line, backgroundColor: c.white },
  roll: { minWidth: 28, textAlign: "center" },
  parent: { gap: 8 },
});
