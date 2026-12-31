import { errorText, get, hasOwnWeek, localName, number, startsFromClasses } from "@vidya/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router, type Href } from "expo-router";
import KeyRound from "lucide-react-native/icons/key-round";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useReducedMotion } from "react-native-reanimated";
import { ActivityIndicator, Linking, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { api, type Me } from "@/api";
import { usePrepare } from "@/attendance";
import { useClasses, useFreshClasses, useWeek } from "@/classes";
import { AllClasses, MyLessons, OwnClasses } from "@/ClassLists";
import { c } from "@/colors";
import { icons } from "@/icons";
import { SchoolMark } from "@/SchoolIcon";
import { hasPassword, marksClasses, may, seesAttendance, seesHomework, seesStudentLeave, useMe, uses } from "@/session";
import { Thought } from "@/Thought";
import { TopBar } from "@/TopBar";
import { Unsent } from "@/Unsent";
import { Block, Blocks, Box, Button, Card, ErrorLine, Heading, Loading, Rise, Screen, Shine, T, Tile, usePull } from "@/ui";

const loadDashboard = () => get(api.GET("/api/v1/dashboard"));

/** The parts of the app, the most important first. One with a page can be pressed, the others say "Soon" until they are built. By role, not by right: they are about what a person is, like the own children or driving a bus. With a module: only when the school has it, or gets it once it is built. `who`: the page opens only for them. */
const parts: { key: keyof typeof icons; text?: string; to?: Href; roles: Me["roles"]; module?: Me["modules"][number]; who?: (me: Me) => boolean }[] = [
  { key: "bus", text: "trip", to: "/bus", roles: ["DRIVER"], module: "BUSES" },
  { key: "attendance", to: "/attendance", roles: ["PARENT", "STUDENT", "TEACHER"], module: "ATTENDANCE", who: seesAttendance },
  { key: "results", to: "/report-card", roles: ["PARENT", "STUDENT"], module: "EXAMS" },
  { key: "homework", to: "/homework", roles: ["PARENT", "STUDENT", "TEACHER"], module: "ASSIGNMENTS", who: seesHomework },
  { key: "notices", to: "/notifications", roles: ["PARENT", "STUDENT", "TEACHER", "DRIVER", "OTHER_STAFF"] },
  { key: "timetable", to: "/timetable", roles: ["PARENT", "STUDENT", "TEACHER"], module: "TIMETABLE" },
  { key: "fees", roles: ["PARENT"], module: "FEE_RECORDS" },
  { key: "bus", to: "/bus", roles: ["PARENT"], module: "BUSES" },
  { key: "leave", to: "/student-leave", roles: ["PARENT", "STUDENT", "TEACHER", "SCHOOL_ADMIN", "PRINCIPAL", "ACCOUNTANT", "DRIVER", "OTHER_STAFF"], module: "ATTENDANCE", who: seesStudentLeave },
  { key: "calendar", to: "/calendar", roles: ["PARENT", "STUDENT", "TEACHER", "DRIVER", "OTHER_STAFF"], module: "CALENDAR" },
  { key: "myDays", to: "/my-days", roles: ["SCHOOL_ADMIN", "PRINCIPAL", "ACCOUNTANT", "TEACHER", "DRIVER", "OTHER_STAFF"], module: "STAFF_ATTENDANCE" },
  { key: "myLeave", to: "/my-leave", roles: ["SCHOOL_ADMIN", "PRINCIPAL", "ACCOUNTANT", "TEACHER", "DRIVER", "OTHER_STAFF"], module: "STAFF_LEAVE" },
  { key: "payslips", to: "/payslips", roles: ["SCHOOL_ADMIN", "PRINCIPAL", "ACCOUNTANT", "TEACHER", "DRIVER", "OTHER_STAFF"], module: "PAYROLL" },
  { key: "meetings", roles: ["PARENT", "TEACHER"] },
  { key: "complaints", roles: ["PARENT", "STUDENT"] },
];

/** Whoever starts from the classes has these parts in them and in the side menu. The tiles stay for what somebody is besides that. */
const besides: Me["roles"] = ["PARENT", "STUDENT", "DRIVER"];

/** The greeting follows the clock, like the sky. */
function partOfDay() {
  const hour = new Date().getHours();
  return hour >= 4 && hour < 12 ? "morning" : hour >= 12 && hour < 17 ? "afternoon" : "evening";
}

/** Who works at the school starts from the classes, families and drivers from the tiles. One person can have several roles: a teacher whose child studies here sees both. */
export default function Home() {
  const { t } = useTranslation();
  const me = useMe();
  const is = (...roles: Me["roles"]) => me.roles.some((r) => roles.includes(r));
  const office = may(me, "SEE_SCHOOL");
  const client = useQueryClient();
  const dashboard = useQuery({ queryKey: ["dashboard"], queryFn: loadDashboard, enabled: office });
  // The classes of a teacher are on the phone before the internet is gone
  usePrepare(marksClasses(me));
  const starts = startsFromClasses(me);
  const classes = useClasses();
  useFreshClasses();
  // Without a class, or without internet, the tiles lead on
  const inClasses = starts && (classes.isPending || !!classes.data?.classes.length);
  const phone = me.school.phone;
  const sends = may(me, "SEND_NOTIFICATIONS") && uses(me, "NOTICES");
  const tiles = parts.filter((x) => is(...x.roles.filter((r) => !inClasses || besides.includes(r))) && (!x.module || (uses(me, x.module) ? !x.who || x.who(me) : me.soon.includes(x.module))));
  return (
    <Screen
      row={<TopBar />}
      first={(gone) => <Thought gone={gone} />}
      hello={[t(`home.${partOfDay()}`), me.name]}
      refreshControl={usePull(() => client.refetchQueries())}
    >
      <Unsent />
      {office && <Forgot n={dashboard.data?.password_requests ?? 0} />}
      {starts && <Start q={classes} />}
      {tiles.length > 0 && (
        <Rise style={s.tiles}>
          {tiles.map(({ key, text = key, to: page, module }, i) => {
            const to = !module || uses(me, module) ? page : undefined;
            return <Tile key={text} icon={icons[key]} text={t(`home.${text}`)} small={to ? undefined : t("home.soonTag")} big={i < 2} onPress={to ? () => router.push(to) : undefined} />;
          })}
        </Rise>
      )}
      {office && <Office q={dashboard} />}
      {is("PARENT", "STUDENT") && (
        <View style={s.part}>
          <Heading>{is("STUDENT") ? t("home.me") : t("home.children")}</Heading>
          {me.students.length === 0 && <Box><T>{t("home.noChildren")}</T></Box>}
          <Students list={me.students} />
        </View>
      )}

      {(sends || phone || hasPassword(me)) && <Rise at={2} style={s.part}>
        <Heading>{t("home.actions")}</Heading>
        {sends && <Card icon={icons.send} text={t("notify.write")} onPress={() => router.push("/send")} />}
        <View style={s.pair}>
          {phone && <Card icon={icons.call} text={t("home.callSchool")} small={phone} onPress={() => void Linking.openURL(`tel:${phone.replace(/[^\d+]/g, "")}`)} />}
          {hasPassword(me) && <Card icon={icons.password} text={t("account.password")} onPress={() => router.push("/password")} />}
        </View>
      </Rise>}
    </Screen>
  );
}

/** The lesson that is on or comes next, the rest of the day, the own classes, and all others somebody can open. */
function Start({ q }: { q: ReturnType<typeof useClasses> }) {
  const { t } = useTranslation();
  const me = useMe();
  const teaches = hasOwnWeek(me);
  // Both at once, so that nothing jumps
  const week = useWeek({}, teaches);
  if (q.isPending || (teaches && week.isPending)) return <Loading />;
  if (!q.data) return <Box><ErrorLine error={q.error} /><Button kind="quiet" text={t("app.retry")} onPress={() => void q.refetch()} /></Box>;
  const all = q.data.classes;
  const own = all.filter((x) => x.mine);
  const others = all.filter((x) => !x.mine);
  const whole = may(me, "SEE_SCHOOL");
  return (
    <>
      {teaches && <MyLessons classes={all} />}
      {own.length > 0 && <Rise at={3} style={s.part}><Heading>{t("attendance.myClasses")}</Heading><OwnClasses classes={own} /></Rise>}
      {others.length > 0 && <Rise at={own.length ? 4 : 1} style={s.part}><Heading>{t(own.length ? "people.allClasses" : "dashboard.classes")}</Heading><AllClasses data={q.data} classes={own.length ? all : others} /></Rise>}
      {!all.length && (
        <Box>
          <T kind="strong">{t(whole ? "classes.noneAtAll" : "classes.noClass")}</T>
          <T color={c.muted}>{t(whole ? "classes.noneAtAllText" : "classes.noClassText")}</T>
        </Box>
      )}
    </>
  );
}

/** Somebody waits for the office, so this stands above everything else. */
function Forgot({ n }: { n: number }) {
  const { t } = useTranslation();
  if (!n) return null;
  return (
    <View style={s.notice}>
      <Shine />
      <KeyRound size={24} color={c.white} />
      <View style={s.fill}>
        <T kind="strong" color={c.white}>{t("home.forgot", { n: number(n) })}</T>
        <T kind="small" color={c.white}>{t("home.forgotText")}</T>
      </View>
    </View>
  );
}

/** Several children: swipe from card to card. */
function Students({ list }: { list: Me["students"] }) {
  const { width } = useWindowDimensions();
  const [at, setAt] = useState(0);
  const step = width - 52;
  if (list.length < 2) return list.map((x) => <Rise key={x.id} at={1}><StudentCard student={x} /></Rise>);
  return (
    <>
      <ScrollView
        horizontal showsHorizontalScrollIndicator={false} snapToInterval={step} decelerationRate="fast" scrollEventThrottle={32}
        onScroll={(e) => setAt(Math.min(list.length - 1, Math.max(0, Math.round(e.nativeEvent.contentOffset.x / step))))}
        style={s.wide} contentContainerStyle={s.cards}
      >
        {list.map((x, i) => <Rise key={x.id} at={i + 1} style={{ width: step - 12 }}><StudentCard student={x} /></Rise>)}
      </ScrollView>
      <View style={s.dots} importantForAccessibility="no-hide-descendants">
        {list.map((x, i) => i === at
          ? <View key={x.id} style={s.count}><T kind="small" color={c.white} style={s.countText}>{i + 1}/{list.length}</T></View>
          : <View key={x.id} style={s.dot} />)}
      </View>
    </>
  );
}

/** Like a card in a phone wallet. */
function StudentCard({ student: x }: { student: Me["students"][number] }) {
  const { t } = useTranslation();
  const { school } = useMe();
  const facts = [
    [t("people.class"), x.class_name && `${x.class_name}-${x.section_name}`],
    [t("people.roll"), x.roll_no],
    [t("people.studentId"), x.student_id],
  ].filter(([, value]) => value);
  return (
    <View style={s.card} accessible>
      <View style={s.mark}><SchoolMark school={school} style={s.markSize} /></View>
      <Shine />
      <View style={s.person}>
        <View style={s.letter} importantForAccessibility="no"><T kind="heading" color={c.white}>{[...localName(x)][0]}</T></View>
        <T kind="heading" color={c.white} style={s.fill}>{localName(x)}</T>
      </View>
      <View style={s.facts}>
        {facts.map(([name, value]) => (
          <View key={name}>
            <T kind="small" color={c.line}>{name}</T>
            <T kind="number" color={c.white}>{value}</T>
          </View>
        ))}
      </View>
    </View>
  );
}

/** Counts up to the number once, like "Count Up" of React Bits. */
function Count({ to, color }: { to: number; color: string }) {
  const still = useReducedMotion();
  const [part, setPart] = useState(0);
  useEffect(() => {
    const start = Date.now();
    let id = requestAnimationFrame(function step() {
      const p = Math.min(1, (Date.now() - start) / 900);
      setPart(1 - (1 - p) ** 3);
      if (p < 1) id = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(id);
  }, []);
  return <T kind="number" color={color} style={s.big} accessibilityLabel={number(to)}>{number(still ? to : Math.round(to * part))}</T>;
}

function Office({ q }: { q: ReturnType<typeof useQuery<Awaited<ReturnType<typeof loadDashboard>>>> }) {
  const { t } = useTranslation();
  const d = q.data;
  if (!d) {
    return (
      <Box>
        {q.isError ? <><T>{errorText(q.error)}</T><Button kind="quiet" text={t("app.retry")} onPress={() => void q.refetch()} /></> : <ActivityIndicator color={c.ink} size="large" />}
      </Box>
    );
  }
  const tiles = [["students", d.students, icons.students], ["parents", d.parents, icons.parents], ["teachers", d.teachers, icons.teachers], ["office", d.staff, icons.staff]] as const;
  return (
    <View style={s.part}>
      <Heading>{t("home.office")}</Heading>
      <Blocks>
        {tiles.map(([k, n, icon], i) => (
          <Block key={k} at={i} icon={icon} strong={i === 0}>
            <Count to={n} color={i === 0 ? c.white : c.ink} />
            <T kind="small" color={i === 0 ? c.white : c.muted} style={s.name}>{t(`dashboard.${k}`)}</T>
          </Block>
        ))}
      </Blocks>
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  part: { gap: 16 },
  wide: { marginHorizontal: -20, marginVertical: -30 },
  cards: { gap: 12, paddingHorizontal: 20, paddingVertical: 30 },
  card: {
    borderRadius: 32, borderCurve: "continuous", padding: 22, gap: 24, overflow: "hidden", backgroundColor: c.ink, borderWidth: 1, borderColor: "rgba(255,255,255,0.2)",
    backgroundImage: "linear-gradient(130deg, rgba(255,255,255,0.30), rgba(255,255,255,0.02) 42%, rgba(255,255,255,0.20))",
    boxShadow: "inset 0px 1px 0px rgba(255,255,255,0.4), 0px 12px 26px rgba(10,12,17,0.25)",
  },
  mark: { position: "absolute", right: -50, top: -30, opacity: 0.12 },
  markSize: { width: 230, height: 230 },
  person: { flexDirection: "row", alignItems: "center", gap: 14 },
  letter: { width: 52, height: 52, borderRadius: 26, backgroundColor: "rgba(255,255,255,0.14)", borderWidth: 1.5, borderColor: "rgba(255,255,255,0.6)", alignItems: "center", justifyContent: "center" },
  facts: { flexDirection: "row", flexWrap: "wrap", gap: 28 },
  notice: { flexDirection: "row", alignItems: "center", gap: 14, overflow: "hidden", backgroundColor: c.ink, borderRadius: 30, borderCurve: "continuous", padding: 20 },
  tiles: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  pair: { flexDirection: "row", gap: 12 },
  big: { fontSize: 36, lineHeight: 44 },
  name: { maxWidth: "70%" },
  dots: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 3, backgroundColor: "#B9C4D8" },
  count: { backgroundColor: c.ink, borderRadius: 11, paddingHorizontal: 10 },
  countText: { fontSize: 12, lineHeight: 22, fontWeight: "700" },
});
