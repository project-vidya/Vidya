import { addMonths, allMarks, dayText, get, localName, monthGrid, monthText, number, weekdays, type Mark, type Schema } from "@vidya/shared";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, RefreshControl, StyleSheet, View } from "react-native";
import { api, type Me } from "./api";
import { useToday } from "./attendance";
import { c } from "./colors";
import { Sign, Stepper } from "./marks";
import { useMe } from "./session";
import { TopBar } from "./TopBar";
import { Box, Choice, ErrorLine, Heading, Loading, Problem, Screen, T } from "./ui";

type Data = Schema["MyMonth"];
const load = (student: number, month?: string) => get(api.GET("/api/v1/me/attendance", { params: { query: { student, month } } }));

/** A family looks at one month of one child, a student at the own one. */
export function Month({ top }: { top?: ReactNode }) {
  const { t } = useTranslation();
  const { students } = useMe();
  const [chosen, setChosen] = useState<number>();
  const child = students.find((x) => x.id === chosen) ?? students[0];
  return child ? <Child child={child} onChild={students.length > 1 ? setChosen : undefined} top={top} /> : (
    <Screen row={<TopBar />} title={t("home.attendance")}>{top}<Box><T>{t("home.noChildren")}</T></Box></Screen>
  );
}

function Child({ child, onChild, top }: { child: Me["students"][number]; onChild?: (id: number) => void; top?: ReactNode }) {
  const { t } = useTranslation();
  const { students } = useMe();
  const today = useToday();
  /** Empty: this month, which the server knows best */
  const [picked, setPicked] = useState<string | null>(null);
  const [pulled, setPulled] = useState(false);
  const q = useQuery({ queryKey: ["attendance", "month", child.id, picked ?? "now"], queryFn: () => load(child.id, picked ?? undefined), placeholderData: keepPreviousData });
  // From when to when there are months. Stays while another month is loading, or cannot be loaded
  const [bounds, setBounds] = useState<Data>();
  if (q.data && q.data !== bounds) setBounds(q.data);
  const last = (bounds?.today ?? today).slice(0, 7);
  const first = bounds?.year_starts_on.slice(0, 7) ?? last;
  const month = picked ?? last;
  const go = (next: string) => setPicked(next === last ? null : next);
  // What is shown until the new month is there belongs to another one, perhaps to another child
  const data = q.isPlaceholderData ? undefined : q.data;
  const refresh = async () => {
    setPulled(true);
    await q.refetch();
    setPulled(false);
  };
  return (
    <Screen
      row={<TopBar />} title={t("home.attendance")}
      refreshControl={<RefreshControl refreshing={pulled} onRefresh={() => void refresh()} colors={[c.white]} progressBackgroundColor={c.ink} tintColor={c.white} />}
    >
      {top}
      {onChild && (
        <View style={s.choices} accessibilityRole="radiogroup">
          {students.map((x) => <Choice key={x.id} text={localName(x)} on={x.id === child.id} onPress={() => onChild(x.id)} />)}
        </View>
      )}
      <View>
        <T kind="heading">{localName(child)}</T>
        {child.class_name && <T color={c.muted}>{t("attendance.of", { label: `${child.class_name}-${child.section_name}` })}</T>}
      </View>
      {q.isPending ? <Loading /> : !bounds ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <Stepper
            before={t("attendance.monthBefore")} after={t("attendance.monthAfter")}
            onBefore={month > first ? () => go(addMonths(month, -1)) : undefined}
            onAfter={month < last ? () => go(addMonths(month, 1)) : undefined}
          >
            <T kind="heading" numberOfLines={1} adjustsFontSizeToFit style={s.month}>{monthText(month)}</T>
          </Stepper>
          {!data && q.isError ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
            <>
              <ErrorLine error={q.error} />
              {data && !data.days.length && <T kind="strong" style={s.center}>{t("attendance.noneInMonth")}</T>}
              <Calendar month={month} days={data?.days ?? []} today={bounds.today} busy={!data} />
              {data && <Totals data={data} />}
              <T kind="small" color={c.muted}>{t("attendance.onlyMarked")}</T>
            </>
          )}
        </>
      )}
    </Screen>
  );
}

function Calendar({ month, days, today, busy }: { month: string; days: Data["days"]; today: string; busy: boolean }) {
  const { t } = useTranslation();
  const marks = new Map(days.map((x) => [x.on, x.mark]));
  return (
    <Box style={s.calendar}>
      <View style={s.week} importantForAccessibility="no-hide-descendants">
        {weekdays().map((x) => <T key={x.bit} kind="small" color={c.muted} numberOfLines={1} adjustsFontSizeToFit style={s.head}>{x.name}</T>)}
      </View>
      {monthGrid(month).map((week, i) => (
        <View key={i} style={s.week}>
          {week.map((on, j) => {
            const mark = on && marks.get(on);
            return (
              <View key={j} style={s.day} accessible={!!on} accessibilityLabel={on ? `${dayText(on)}${mark ? `, ${t(`attendance.mark.${mark}`)}` : ""}` : undefined}>
                {on && <T kind="small" color={on > today ? c.field : c.ink} style={[s.number, on === today && s.today]}>{number(Number(on.slice(8)))}</T>}
                {mark ? <Sign mark={mark} size={32} /> : <View style={s.nothing} />}
              </View>
            );
          })}
        </View>
      ))}
      {busy && <View style={s.busy}><ActivityIndicator color={c.ink} size="large" /></View>}
    </Box>
  );
}

const counted: Record<Mark, keyof Data["counts"]> = { PRESENT: "present", ABSENT: "absent", LATE: "late", HALF_DAY: "half_day", LEAVE: "leave" };

/** The totals of the month, and at the same time what the letters mean */
function Totals({ data }: { data: Data }) {
  const { t } = useTranslation();
  return (
    <View style={s.part}>
      <Heading>{`${t("attendance.markedDays")}: ${number(data.days.length)}`}</Heading>
      <View style={s.totals}>
        {allMarks.map((mark) => (
          <View key={mark} style={s.total} accessible>
            <Sign mark={mark} size={36} />
            <T style={s.fill}>{t(`attendance.mark.${mark}`)}</T>
            <T kind="number">{number(data.counts[counted[mark]])}</T>
          </View>
        ))}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  center: { textAlign: "center" },
  part: { gap: 14 },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  month: { fontSize: 24, lineHeight: 38 },
  calendar: { padding: 8, paddingVertical: 14, gap: 6 },
  week: { flexDirection: "row" },
  head: { flex: 1, textAlign: "center", fontSize: 13, fontWeight: "600" },
  day: { flex: 1, alignItems: "center", gap: 2, minHeight: 60 },
  number: { fontSize: 13, lineHeight: 22, minWidth: 24, textAlign: "center", fontWeight: "500" },
  // The own day of the calendar, without another colour
  today: { fontWeight: "700", borderBottomWidth: 2.5, borderColor: c.ink },
  nothing: { height: 32 },
  busy: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  totals: { gap: 10 },
  total: { flexDirection: "row", alignItems: "center", gap: 14 },
});
