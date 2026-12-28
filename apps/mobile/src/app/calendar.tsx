import { calendarDay, entriesIn, get, localTitle, monthGrid, number, type CalendarEntry, type DayLook, type SchoolCalendar } from "@vidya/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api } from "@/api";
import { c } from "@/colors";
import { Dates, MonthGrid, MonthStepper, Who } from "@/MonthGrid";
import { useMe } from "@/session";
import { TopBar } from "@/TopBar";
import { Box, ErrorLine, Heading, Loading, Problem, Screen, T, usePull } from "@/ui";

const load = (student?: number) => get(api.GET("/api/v1/calendar", { params: { query: { student } } }));

/** The school year, a month at a time. A family sees what is for the class of the child, all others the whole school. */
export default function Calendar() {
  const { t } = useTranslation();
  const { roles, students } = useMe();
  const staff = roles.some((r) => r !== "PARENT" && r !== "STUDENT");
  const [chosen, setChosen] = useState<number>();
  const child = students.find((x) => x.id === chosen) ?? (staff ? undefined : students[0]);
  /** Empty: this month */
  const [picked, setPicked] = useState<string>();
  const q = useQuery({ queryKey: ["calendar", child?.id ?? "whole"], queryFn: () => load(child?.id) });
  const data = q.data;
  return (
    <Screen row={<TopBar />} title={t("home.calendar")} refreshControl={usePull(q.refetch)}>
      <Who child={child} whole={staff} onChoose={setChosen} />
      {q.isPending ? <Loading /> : !data ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          <Year data={data} whole={!child} picked={picked} go={setPicked} />
        </>
      )}
    </Screen>
  );
}

function Year({ data, whole, picked, go }: { data: SchoolCalendar; whole: boolean; picked?: string; go: (month: string) => void }) {
  const { t } = useTranslation();
  const { today, year, entries } = data;
  const [first, last] = [year.starts_on.slice(0, 7), year.ends_on.slice(0, 7)];
  const wanted = picked ?? today.slice(0, 7);
  // The next year may not be started yet
  const month = wanted < first ? first : wanted > last ? last : wanted;
  const days = monthGrid(month).flat().filter((x) => x !== null);
  const [start, end] = [days[0]!, days.at(-1)!];
  const here = entriesIn(entries, start, end);
  const next = here.length ? undefined : entries.find((e) => e.from_date > end && e.to_date >= today);
  return (
    <>
      <MonthStepper month={month} first={first} last={last} go={go} />
      <MonthGrid
        month={month}
        day={(on) => {
          const { look, more, entries: list } = calendarDay(data, on);
          return {
            look: <Day on={on} look={look} more={more} today={on === today} />,
            says: [on === today && t("attendance.today"), look === "DAY_OFF" && t("calendar.DAY_OFF"), ...list.map((e) => `${t(`calendar.${e.kind}`)}: ${localTitle(e)}`)],
          };
        }}
      />
      <View style={s.legend}>
        {(["HOLIDAY", "DAY_OFF", "SCHOOL_DAY"] as const).map((look) => <Meaning key={look} look={look} text={t(`calendar.${look}`)} />)}
        <Meaning more text={t(whole ? "calendar.more" : "calendar.EVENT")} />
      </View>
      {here.length > 0 ? <Entries title={t("calendar.inMonth")} list={here} start={start} /> : <T>{t("calendar.none")}</T>}
      {next && <Entries title={t("calendar.next")} list={[next]} start={start} />}
    </>
  );
}

/** Holiday black, weekly day off dashed, extra school day with a thick edge, a dot for an event. Without `on` it stands in the legend. */
function Day({ on, look, more, today }: { on?: string; look?: DayLook | null; more?: boolean; today?: boolean }) {
  const color = look === "HOLIDAY" ? c.white : c.ink;
  return (
    <View style={[s.day, !on && s.small, look && s[look]]} importantForAccessibility="no-hide-descendants">
      {on && <T color={color} style={[s.number, today && s.today]}>{number(Number(on.slice(8)))}</T>}
      <View style={[s.dot, more && { backgroundColor: color }]} />
    </View>
  );
}

const Meaning = ({ text, ...day }: { text: string; look?: DayLook; more?: boolean }) => (
  <View style={s.meaning}><Day {...day} /><T kind="small" style={s.shrink}>{text}</T></View>
);

/** `start`: the first day of the month on the page. What began before it stands there. */
function Entries({ title, list, start }: { title: string; list: CalendarEntry[]; start: string }) {
  const { t } = useTranslation();
  return (
    <View style={s.part}>
      <Heading>{title}</Heading>
      {list.map((e) => (
        <Box key={e.id} style={s.entry}>
          <Day on={e.from_date < start ? start : e.from_date} look={e.kind === "EVENT" ? null : e.kind} more={e.kind === "EVENT"} />
          <View style={s.fill} accessible>
            <T kind="strong">{localTitle(e)}</T>
            <Dates from={e.from_date} to={e.to_date} />
            <T kind="small" color={c.muted}>
              {t(`calendar.${e.kind}`)}, {e.classes.length ? t("calendar.forClasses", { names: e.classes.map((x) => x.name).join(", ") }) : t("calendar.whole")}
            </T>
          </View>
        </Box>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  shrink: { flexShrink: 1 },
  part: { gap: 14 },
  day: { width: 40, minHeight: 44, borderRadius: 14, borderCurve: "continuous", alignItems: "center", justifyContent: "center", gap: 2 },
  small: { width: 28, minHeight: 28, borderRadius: 9 },
  HOLIDAY: { backgroundColor: c.ink },
  DAY_OFF: { borderWidth: 1.5, borderStyle: "dashed", borderColor: c.field },
  SCHOOL_DAY: { borderWidth: 3, borderColor: c.ink },
  number: { lineHeight: 24, minWidth: 24, textAlign: "center", fontWeight: "500" },
  // As in the attendance of a child
  today: { fontWeight: "700", borderBottomWidth: 2.5, borderColor: c.ink },
  dot: { width: 6, height: 6, borderRadius: 3 },
  legend: { flexDirection: "row", flexWrap: "wrap", columnGap: 20, rowGap: 10 },
  meaning: { flexDirection: "row", alignItems: "center", gap: 10, maxWidth: "100%" },
  entry: { flexDirection: "row", alignItems: "center", gap: 14 },
});
