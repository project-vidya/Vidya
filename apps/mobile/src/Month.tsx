import { allMarks, get, holidays, leaveRuns, localTitle, number, whyClosed, type Mark, type Schema } from "@vidya/shared";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api, type Me } from "./api";
import { useToday } from "./attendance";
import { c } from "./colors";
import { Sign } from "./marks";
import { Dates, MonthGrid, MonthStepper, Who } from "./MonthGrid";
import { useChild, useMe } from "./session";
import { TopBar } from "./TopBar";
import { Box, ErrorLine, Heading, Loading, Problem, Screen, T, usePull } from "./ui";

/** What a month of a child and one of somebody who works here have in common */
type Data = Pick<Schema["MyMonth"], "today" | "days" | "counts" | "closed"> & { /** Approved leave, only of somebody who works here */ leave?: Schema["MyLeaveDay"][] };
const load = (student: number, month?: string) => get(api.GET("/api/v1/me/attendance", { params: { query: { student, month } } }));

/** A family looks at one month of one child, a student at the own one. */
export function Month({ top }: { top?: ReactNode }) {
  const { t } = useTranslation();
  const { students } = useMe();
  const [chosen, setChosen] = useChild();
  const child = students.find((x) => x.id === chosen) ?? students[0];
  return child ? <Child child={child} onChild={setChosen} top={top} /> : (
    <Screen row={<TopBar />} title={t("home.attendance")}>{top}<Box><T>{t("home.noChildren")}</T></Box></Screen>
  );
}

const Child = ({ child, onChild, top }: { child: Me["students"][number]; onChild: (id?: number) => void; top?: ReactNode }) => (
  <Months
    title="home.attendance" note="attendance.onlyMarked" of={child.id} load={(month) => load(child.id, month)} first={(d) => d.year_starts_on.slice(0, 7)}
    top={<>{top}<Who child={child} onChoose={onChild} /></>}
  />
);

/** A page with one month after the other. `of`: whose, `first`: the first month there is, `title` and `note` are names of texts. */
export function Months<D extends Data>({ title, note, of, load, first: firstOf, top, more, preview }: {
  title: string; note: string; of: number | "me"; load: (month?: string) => Promise<D>; first: (d: D) => string; top?: ReactNode; more?: (d: D) => ReactNode; preview?: boolean;
}) {
  const { t } = useTranslation();
  const today = useToday();
  /** Empty: this month, which the server knows best */
  const [picked, setPicked] = useState<string | null>(null);
  const q = useQuery({ queryKey: ["attendance", "month", of, picked ?? "now"], queryFn: () => load(picked ?? undefined), placeholderData: keepPreviousData });
  // From when to when there are months. Stays while another month is loading, or cannot be loaded
  const [bounds, setBounds] = useState<D>();
  if (q.data && q.data !== bounds) setBounds(q.data);
  const last = (bounds?.today ?? today).slice(0, 7);
  const first = bounds ? firstOf(bounds) : last;
  const month = picked ?? last;
  const go = (next: string) => setPicked(next === last ? null : next);
  // What is shown until the new month is there belongs to another one, perhaps to another child
  const data = q.isPlaceholderData ? undefined : q.data;
  return (
    <Screen row={!preview && <TopBar />} title={t(title)} refreshControl={usePull(q.refetch)}>
      {top}
      {q.isPending ? <Loading /> : !bounds ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <MonthStepper month={month} first={first} last={last} go={go} />
          {!data && q.isError ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
            <>
              <ErrorLine error={q.error} />
              {data && !data.days.length && !data.leave?.length && <T kind="strong" style={s.center}>{t("attendance.noneInMonth")}</T>}
              <Days month={month} data={data} today={bounds.today} />
              {data && <Totals data={data} />}
              {!!data?.leave?.length && <Leave list={leaveRuns(data.leave)} />}
              {data && <Holidays list={holidays(data.closed)} />}
              {data && more?.(data)}
              <T kind="small" color={c.muted}>{t(note)}</T>
            </>
          )}
        </>
      )}
    </Screen>
  );
}

function Days({ month, data, today }: { month: string; data?: Data; today: string }) {
  const { t } = useTranslation();
  const marks = new Map(data?.days.map((x) => [x.on, x.mark]));
  const closed = new Map(data?.closed.map((x) => [x.on, x]));
  const leave = new Map(data?.leave?.map((x) => [x.on, x]));
  return (
    <MonthGrid
      month={month} busy={!data}
      day={(on) => {
        const [away, off] = [leave.get(on), closed.get(on)];
        // With half a day of leave the mark is about the other half, and goes first
        const mark = marks.get(on) ?? (away && "LEAVE");
        return {
          look: (
            <>
              <T kind="small" color={on > today ? c.field : c.ink} style={[s.number, on === today && s.today]}>{number(Number(on.slice(8)))}</T>
              {mark ? <Sign mark={mark} size={32} /> : <NoSchool size={32} hidden={!off} />}
            </>
          ),
          says: mark ? [t(`attendance.mark.${mark}`), !!away?.half && `${t("attendance.mark.LEAVE")}: ${t(`leave.half.${away.half}`)}`] : off ? [t("attendance.noSchool"), whyClosed(off)] : [],
        };
      }}
    />
  );
}

/** Dashed, like a day off in the calendar */
const NoSchool = ({ size, hidden }: { size: number; hidden?: boolean }) => <View style={[{ width: size, height: size, borderRadius: size * 0.32 }, !hidden && s.off]} />;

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
        {data.closed.length > 0 && (
          <View style={s.total} accessible>
            <NoSchool size={36} />
            <T style={s.fill}>{t("attendance.noSchool")}</T>
            <T kind="number">{number(data.closed.filter((x) => x.on <= data.today).length)}</T>
          </View>
        )}
      </View>
    </View>
  );
}

/** Approved leave of the month, also ahead */
function Leave({ list }: { list: ReturnType<typeof leaveRuns> }) {
  const { t } = useTranslation();
  return (
    <View style={s.part}>
      <Heading>{t("attendance.mark.LEAVE")}</Heading>
      {list.map((x) => <View key={x.on} accessible><Dates from={x.on} to={x.to} />{x.half && <T kind="small" color={c.muted}>{t(`leave.half.${x.half}`)}</T>}</View>)}
    </View>
  );
}

/** The names of the days without school. A weekly day off has none. */
function Holidays({ list }: { list: ReturnType<typeof holidays> }) {
  const { t } = useTranslation();
  if (!list.length) return null;
  return (
    <View style={s.part}>
      <Heading>{t("calendar.HOLIDAY")}</Heading>
      {list.map((x) => <View key={x.on}><T kind="strong">{localTitle(x)}</T><Dates from={x.on} to={x.to} /></View>)}
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  center: { textAlign: "center" },
  part: { gap: 14 },
  number: { fontSize: 13, lineHeight: 22, minWidth: 24, textAlign: "center", fontWeight: "500" },
  // The own day of the calendar, without another colour
  today: { fontWeight: "700", borderBottomWidth: 2.5, borderColor: c.ink },
  off: { borderWidth: 1.5, borderStyle: "dashed", borderColor: c.field },
  totals: { gap: 10 },
  total: { flexDirection: "row", alignItems: "center", gap: 14 },
});
