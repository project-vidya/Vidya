import { answersRequests, errorText, get, glance, rupees, hasOwnWeek, homeBlocks, localName, number, rolesAs, splitTiles, todayLast, homeAs, usesBoth, type HomeBlock } from "@vidya/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router, type Href } from "expo-router";
import KeyRound from "lucide-react-native/icons/key-round";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useReducedMotion } from "react-native-reanimated";
import { ActivityIndicator, Linking, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { api, type Me, type Schema } from "@/api";
import { usePrepare, useToday } from "@/attendance";
import { useClasses, useFreshClasses, useWeek } from "@/classes";
import { AllClasses, MyLessons, OwnClasses } from "@/ClassLists";
import { c } from "@/colors";
import { icons } from "@/icons";
import { SchoolMark } from "@/SchoolIcon";
import { hasPassword, marksClasses, may, seesAttendance, seesHomework, seesStaffLeave, seesStudentLeave, useAs, useMe, uses } from "@/session";
import { Thought } from "@/Thought";
import { TopBar } from "@/TopBar";
import { ChildSwitch, Today, useChosenChild } from "@/Today";
import { Unsent } from "@/Unsent";
import { Block, Blocks, Box, Button, Card, Choice, ErrorLine, Heading, Loading, Popup, Press, Rise, Screen, Shine, T, Tile, black, usePull } from "@/ui";

const loadDashboard = () => get(api.GET("/api/v1/dashboard"));

/** The parts of the app, the most important first. One with a page can be pressed, the others say "Soon" until they are built. By role, not by right: they are about what a person is, like the own children or driving a bus. With a module: only when the school has it, or gets it once it is built. `who`: the page opens only for them. */
const parts: { key: keyof typeof icons; text?: string; to?: Href; roles: Me["roles"]; module?: Me["modules"][number]; who?: (me: Me) => boolean }[] = [
  { key: "bus", text: "trip", to: "/bus", roles: ["DRIVER"], module: "BUSES" },
  { key: "attendance", to: "/attendance", roles: ["PARENT", "STUDENT", "TEACHER"], module: "ATTENDANCE", who: seesAttendance },
  { key: "results", to: "/report-card", roles: ["PARENT", "STUDENT"], module: "EXAMS" },
  { key: "syllabus", to: "/syllabus", roles: ["PARENT", "STUDENT"], module: "STUDY" },
  { key: "homework", to: "/homework", roles: ["PARENT", "STUDENT", "TEACHER"], module: "ASSIGNMENTS", who: seesHomework },
  { key: "notices", to: "/notifications", roles: ["PARENT", "STUDENT", "TEACHER", "DRIVER", "OTHER_STAFF"] },
  { key: "timetable", to: "/timetable", roles: ["PARENT", "STUDENT", "TEACHER"], module: "TIMETABLE" },
  { key: "fees", to: "/fees", roles: ["PARENT"], module: "FEE_RECORDS" },
  { key: "fees", text: "feeDesk", to: "/fee-desk", roles: ["SCHOOL_ADMIN", "PRINCIPAL", "ACCOUNTANT", "TEACHER", "OTHER_STAFF"], module: "FEE_RECORDS", who: (me) => may(me, "COLLECT_FEES") },
  { key: "bus", to: "/bus", roles: ["PARENT"], module: "BUSES" },
  { key: "leave", to: "/student-leave", roles: ["PARENT", "STUDENT", "TEACHER", "SCHOOL_ADMIN", "PRINCIPAL", "ACCOUNTANT", "DRIVER", "OTHER_STAFF"], module: "ATTENDANCE", who: seesStudentLeave },
  { key: "calendar", to: "/calendar", roles: ["PARENT", "STUDENT", "TEACHER", "DRIVER", "OTHER_STAFF"], module: "CALENDAR" },
  { key: "calendar", text: "events", to: "/events", roles: ["PARENT", "STUDENT", "TEACHER", "DRIVER", "OTHER_STAFF"], module: "EVENTS" },
  { key: "myDays", to: "/my-days", roles: ["SCHOOL_ADMIN", "PRINCIPAL", "ACCOUNTANT", "TEACHER", "DRIVER", "OTHER_STAFF"], module: "STAFF_ATTENDANCE" },
  { key: "myLeave", to: "/my-leave", roles: ["SCHOOL_ADMIN", "PRINCIPAL", "ACCOUNTANT", "TEACHER", "DRIVER", "OTHER_STAFF"], module: "STAFF_LEAVE" },
  { key: "payslips", to: "/payslips", roles: ["SCHOOL_ADMIN", "PRINCIPAL", "ACCOUNTANT", "TEACHER", "DRIVER", "OTHER_STAFF"], module: "PAYROLL" },
  { key: "complaints", text: "writeSchool", to: "/requests", roles: ["PARENT"], module: "REQUESTS" },
  { key: "certificates", to: "/certificates", roles: ["PARENT"], module: "CERTIFICATES" },
  { key: "homework", text: "library", to: "/library", roles: ["PARENT", "STUDENT"], module: "LIBRARY" },
  { key: "meetings", to: "/ptm", roles: ["PARENT"], module: "PTM" },
];

/** Whoever starts from the classes has these parts in them and in the side menu. The tiles stay for what somebody is besides that. */
const besides: Me["roles"] = ["PARENT", "STUDENT", "DRIVER"];

/** The greeting follows the clock, like the sky. */
function partOfDay() {
  const hour = new Date().getHours();
  return hour >= 4 && hour < 12 ? "morning" : hour >= 12 && hour < 17 ? "afternoon" : "evening";
}

/**
 * Who works at the school starts from the classes, families from the Today card of the chosen child, drivers from the tiles. A login that
 * is both staff and family chooses with "Use the app as". Which blocks show for whom says `homeBlocks`.
 */
export default function Home() {
  const { t } = useTranslation();
  const me = useMe();
  const [chosen, setAs] = useAs();
  const use = homeAs(me, chosen);
  const roles = rolesAs(me, use);
  const blocks = homeBlocks(me, use);
  const shows = (b: HomeBlock) => blocks.includes(b);
  const is = (...these: Me["roles"]) => roles.some((r) => these.includes(r));
  const client = useQueryClient();
  const dashboard = useQuery({ queryKey: ["dashboard"], queryFn: loadDashboard, enabled: shows("numbers") });
  // The classes of a teacher are on the phone before the internet is gone
  usePrepare(marksClasses(me));
  const classes = useClasses();
  useFreshClasses();
  // Without a class, or without internet, the tiles lead on
  const inClasses = shows("classes") && (classes.isPending || !!classes.data?.classes.length);
  const phone = me.school.phone;
  const sends = use === "staff" && may(me, "SEND_NOTIFICATIONS") && uses(me, "NOTICES");
  // A part comes on home once it is built and the school has it: no tile says "Soon"
  const all = parts.filter((x) => x.to && is(...x.roles.filter((r) => !inClasses || besides.includes(r))) && (!x.module || uses(me, x.module)) && (!x.who || x.who(me)));
  const { shown, more } = splitTiles(use === "family" ? todayLast(all) : all);
  const at = (b: HomeBlock): ReactNode => {
    switch (b) {
      case "passwords": return <Forgot key={b} />;
      case "classes": return <Start key={b} q={classes} />;
      case "school": return <School key={b} classes={classes.data?.classes} />;
      case "fees": return <Fees key={b} />;
      case "today": return <View key={b} style={s.part}><ChildSwitch /><Today /></View>;
      case "tiles": return shown.length > 0 && <Tiles key={b} shown={shown} more={more} />;
      case "numbers": return <Office key={b} q={dashboard} />;
      case "children": return (
        <View key={b} style={s.part}>
          <Heading>{is("STUDENT") ? t("home.me") : t("home.children")}</Heading>
          {me.students.length === 0 && <Box><T>{t("home.noChildren")}</T></Box>}
          <Students list={me.students} />
        </View>
      );
      case "actions": return (sends || phone || hasPassword(me)) && (
        <Rise key={b} at={2} style={s.part}>
          <Heading>{t("home.actions")}</Heading>
          {sends && <Card icon={icons.send} text={t("notify.write")} onPress={() => router.push("/send")} />}
          <View style={s.pair}>
            {phone && <Card icon={icons.call} text={t("home.callSchool")} small={phone} onPress={() => void Linking.openURL(`tel:${phone.replace(/[^\d+]/g, "")}`)} />}
            {hasPassword(me) && <Card icon={icons.password} text={t("account.password")} onPress={() => router.push("/password")} />}
          </View>
        </Rise>
      );
    }
  };
  return (
    <Screen
      row={<TopBar />}
      first={(gone) => <Thought gone={gone} />}
      hello={[t(`home.${partOfDay()}`), me.name]}
      refreshControl={usePull(() => client.refetchQueries())}
    >
      {usesBoth(me) && <UseAs use={use} onUse={setAs} />}
      {(use === "staff" || !usesBoth(me)) && <Unsent />}
      {blocks.map(at)}
    </Screen>
  );
}

type Part = (typeof parts)[number];

/** Six on home, the rest in a list under More. */
function Tiles({ shown, more }: { shown: Part[]; more: Part[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const go = (to?: Href) => {
    setOpen(false);
    if (to) router.push(to);
  };
  return (
    <View style={s.part}>
      <Rise style={s.tiles}>
        {shown.map(({ key, text = key, to }, i) => <Tile key={text} icon={icons[key]} text={t(`home.${text}`)} big={i < 2} onPress={() => go(to)} />)}
      </Rise>
      {more.length > 0 && <Button kind="quiet" text={t("homes.more")} onPress={() => setOpen(true)} />}
      <Popup open={open} title={t("homes.moreTitle")} onClose={() => setOpen(false)} bounded>
        <ScrollView contentContainerStyle={s.more}>
          {more.map(({ key, text = key, to }) => (
            <View key={text} style={s.pair}>
              <Card icon={icons[key]} text={t(`home.${text}`)} onPress={() => go(to)} />
            </View>
          ))}
        </ScrollView>
        <Button kind="quiet" text={t("app.close")} onPress={() => setOpen(false)} />
      </Popup>
    </View>
  );
}

/** "Use the app as" Teacher, or as Parent of the child, for one login that is both. The whole home changes. */
function UseAs({ use, onUse }: { use: "staff" | "family"; onUse: (use: "staff" | "family") => void }) {
  const { t } = useTranslation();
  const me = useMe();
  const child = useChosenChild();
  const staff = me.roles.find((r) => r !== "PARENT" && r !== "STUDENT")!;
  const family = me.students.length === 1 && child ? t("homes.parentOf", { name: localName(child) }) : t("role.PARENT");
  return (
    <View style={s.part}>
      <T kind="small" color={c.muted}>{t("homes.useAs")}</T>
      <View style={[s.pair, s.wrap]} accessibilityRole="radiogroup">
        <Choice text={t(`role.${staff}`)} on={use === "staff"} onPress={() => onUse("staff")} />
        <Choice text={family} on={use === "family"} onPress={() => onUse("family")} />
      </View>
    </View>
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

/** Somebody waits for the office, so this stands above everything else. It opens the requests, where a new password is given. */
function Forgot() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["passwords", "count"], queryFn: () => get(api.GET("/api/v1/password-requests", { params: { query: { size: 1 } } })) });
  const n = q.data?.total ?? 0;
  if (!n) return null;
  return (
    <Press onPress={() => router.push("/passwords")} style={s.notice} accessibilityLabel={t("home.forgot", { n: number(n) })}>
      <Shine />
      <KeyRound size={24} color={c.white} />
      <View style={s.fill}>
        <T kind="strong" color={c.white}>{t("home.forgot", { n: number(n) })}</T>
        <T kind="small" color={c.white}>{t("homes.forgotText")}</T>
      </View>
    </Press>
  );
}

/** For the principal: how today goes in the whole school, and what waits for an answer. */
function School({ classes }: { classes?: Schema["ClassCard"][] }) {
  const { t } = useTranslation();
  const me = useMe();
  const today = useToday();
  const leave = seesStaffLeave(me);
  const decides = leave && may(me, "DECIDE_STAFF_LEAVE");
  const answers = answersRequests(me);
  const requests = useQuery({ queryKey: ["requests", "waiting"], queryFn: () => get(api.GET("/api/v1/requests", { params: { query: { status: "WAITING", size: 1 } } })), enabled: answers });
  const count = (query: { status: "APPROVED" | "PENDING"; from?: string; to?: string }) => get(api.GET("/api/v1/staff-leaves", { params: { query: { ...query, size: 1 } } })).then((x) => x.total);
  const away = useQuery({ queryKey: ["staffLeave", "away", today], queryFn: () => count({ status: "APPROVED", from: today, to: today }), enabled: leave });
  const waiting = useQuery({ queryKey: ["staffLeave", "waiting"], queryFn: () => count({ status: "PENDING" }), enabled: decides });
  const g = classes && glance(classes);
  const lines = [
    g && g.all > 0 && t("homes.came", { n: number(g.came), all: number(g.all) }),
    g && g.notMarked > 0 && t("homes.classesNotMarked", { n: number(g.notMarked) }),
    away.data != null && t("homes.staffAway", { n: number(away.data) }),
  ].filter((x) => typeof x === "string");
  return (
    <>
      {lines.length > 0 && (
        <Rise at={1}>
          <View style={[black, s.glance]}>
            <Shine />
            <T kind="small" color={c.line}>{t("homes.glance")}</T>
            {lines.map((x, i) => <T key={i} kind={i ? "strong" : "heading"} color={c.white}>{x}</T>)}
          </View>
        </Rise>
      )}
      {(decides || answers) && (
        <Rise at={2} style={s.part}>
          <Heading>{t("homes.waiting")}</Heading>
          {!!waiting.data && <Card icon={icons.myLeave} text={t("homes.staffLeave", { n: number(waiting.data) })} onPress={() => router.push({ pathname: "/my-leave", params: { view: "staff" } })} />}
          {!!requests.data?.waiting && <Card icon={icons.complaints} text={t("homes.requests", { n: number(requests.data.waiting) })} onPress={() => router.push({ pathname: "/requests", params: { view: "staff" } })} />}
          {(!decides || waiting.data === 0) && (!answers || requests.data?.waiting === 0) && <Box><T color={c.muted}>{t("homes.nothingWaiting")}</T></Box>}
        </Rise>
      )}
    </>
  );
}

/** The fees of the day, for who sees them: taken today, still due, and the families past a last day, which open the fee desk. */
function Fees() {
  const { t } = useTranslation();
  const me = useMe();
  const sees = may(me, "SEE_FEES") && uses(me, "FEE_RECORDS");
  const desk = may(me, "COLLECT_FEES") && uses(me, "FEE_RECORDS");
  const q = useQuery({ queryKey: ["fees", "summary"], queryFn: () => get(api.GET("/api/v1/fees/summary")), enabled: sees });
  if (!sees) return null;
  const d = q.data;
  return (
    <Rise at={1} style={s.part}>
      <Heading>{t("homes.fees")}</Heading>
      {q.isPending ? <ActivityIndicator color={c.ink} /> : !d ? <ErrorLine error={q.error} /> : (
        <>
          <View style={[black, s.glance]}>
            <Shine />
            <T kind="small" color={c.line}>{t("homes.glance")}</T>
            <T kind="heading" color={c.white}>{t("fees.takenTodayLine", { amount: rupees(d.taken_today) })}</T>
            <T kind="strong" color={c.white}>{t("fees.stillDueLine", { amount: rupees(d.still_due) })}</T>
            <T kind="strong" color={c.white}>{t("fees.familiesLateLine", { n: number(d.families_late) })}</T>
          </View>
          {desk && <Card icon={icons.fees} text={t("homes.fees")} small={d.families_late ? t("fees.familiesLateLine", { n: number(d.families_late) }) : undefined} onPress={() => router.push("/fee-desk")} />}
        </>
      )}
    </Rise>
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
  more: { gap: 12 },
  glance: { borderRadius: 32, borderCurve: "continuous", padding: 22, gap: 4, overflow: "hidden" },
  pair: { flexDirection: "row", gap: 12 },
  wrap: { flexWrap: "wrap" },
  big: { fontSize: 36, lineHeight: 44 },
  name: { maxWidth: "70%" },
  dots: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 3, backgroundColor: "#B9C4D8" },
  count: { backgroundColor: c.ink, borderRadius: 11, paddingHorizontal: 10 },
  countText: { fontSize: 12, lineHeight: 22, fontWeight: "700" },
});
