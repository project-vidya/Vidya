import { calendarDay, dueText, noSchool, number, type SchoolCalendar } from "@vidya/shared";
import CalendarDays from "lucide-react-native/icons/calendar-days";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { c } from "./colors";
import { MonthGrid, MonthStepper } from "./MonthGrid";
import { Popup, Press, T, black } from "./ui";

/** A day. Pressed, it opens a month to choose from, with the days from `first` to `last`. */
export function DayField({ label, on, today, first, last, calendar, choose }: {
  label: string; on: string; today: string; first: string; last: string; calendar?: SchoolCalendar; choose: (on: string) => void;
}) {
  const { t } = useTranslation();
  const [month, setMonth] = useState<string>();
  const [from, to] = [first.slice(0, 7), last.slice(0, 7)];
  const note = calendar && noSchool(calendar, on);
  // The day that stands there can be over
  const open = () => setMonth(on < first ? from : on.slice(0, 7));
  return (
    <View style={s.field}>
      <T kind="small" style={s.strong}>{label}</T>
      <Press accessibilityLabel={`${label}: ${dueText(on, today)}`} onPress={open} style={s.date}>
        <T kind="strong" style={s.fill}>{dueText(on, today)}</T>
        <CalendarDays size={22} color={c.ink} />
      </Press>
      {note && <T kind="small" style={s.strong}>{note}</T>}
      <Popup open={!!month} title={label} onClose={() => setMonth(undefined)}>
        {month && (
          <>
            <MonthStepper month={month} first={from} last={to} go={setMonth} />
            <MonthGrid
              month={month}
              day={(day) => {
                const can = day >= first && day <= last;
                return {
                  look: <Day on={day} can={can} chosen={day === on} today={day === today} off={!!calendar && ["HOLIDAY", "DAY_OFF"].includes(calendarDay(calendar, day).look ?? "")} />,
                  says: [day === today && t("homework.today"), calendar ? noSchool(calendar, day) : null],
                  on: day === on,
                  pick: can ? () => { choose(day); setMonth(undefined); } : undefined,
                };
              }}
            />
          </>
        )}
      </Popup>
    </View>
  );
}

/** Dashed without school, as in the calendar. The chosen one is black. */
const Day = ({ on, can, chosen, today, off }: { on: string; can: boolean; chosen: boolean; today: boolean; off: boolean }) => (
  // A new key: Android keeps square corners when a view only gets its gradient later
  <View key={String(chosen)} style={[s.day, off && s.off, chosen && black]}>
    <T color={chosen ? c.white : can ? c.ink : c.field} style={[s.number, today && s.today, today && chosen && { borderColor: c.white }]}>{number(Number(on.slice(8)))}</T>
  </View>
);

const s = StyleSheet.create({
  fill: { flex: 1 },
  strong: { fontWeight: "600" },
  field: { gap: 7 },
  // As a field
  date: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 58, borderRadius: 20, borderCurve: "continuous", borderWidth: 1.5, borderColor: c.field, paddingHorizontal: 18, paddingVertical: 12 },
  day: { width: "92%", maxWidth: 42, minHeight: 44, borderRadius: 14, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  off: { borderWidth: 1.5, borderStyle: "dashed", borderColor: c.field },
  number: { lineHeight: 24, minWidth: 24, textAlign: "center", fontWeight: "500" },
  today: { fontWeight: "700", borderBottomWidth: 2.5, borderColor: c.ink },
});
