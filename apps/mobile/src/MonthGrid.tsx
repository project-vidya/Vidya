import { addMonths, dayText, localName, monthGrid, monthText, weekdayText, weekdays } from "@vidya/shared";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import type { Me } from "./api";
import { c } from "./colors";
import { Stepper } from "./marks";
import { useMe } from "./session";
import { Box, Choice, T } from "./ui";

/** Whose month it is, with a choice when there are several. `whole`: the whole school can be chosen too, which is no child. */
export function Who({ child, whole, onChoose }: { child?: Me["students"][number]; whole?: boolean; onChoose: (id?: number) => void }) {
  const { t } = useTranslation();
  const { students } = useMe();
  return (
    <>
      {students.length + (whole ? 1 : 0) > 1 && (
        <View style={s.choices} accessibilityRole="radiogroup">
          {whole && <Choice text={t("calendar.whole")} on={!child} onPress={() => onChoose()} />}
          {students.map((x) => <Choice key={x.id} text={localName(x)} on={x.id === child?.id} onPress={() => onChoose(x.id)} />)}
        </View>
      )}
      <View>
        <T kind="heading">{child ? localName(child) : t("calendar.whole")}</T>
        {child?.class_name && <T color={c.muted}>{t("attendance.of", { label: `${child.class_name}-${child.section_name}` })}</T>}
      </View>
    </>
  );
}

/** From month to month, as far as there are any. */
export function MonthStepper({ month, first, last, go }: { month: string; first: string; last: string; go: (month: string) => void }) {
  const { t } = useTranslation();
  return (
    <Stepper
      before={t("attendance.monthBefore")} after={t("attendance.monthAfter")}
      onBefore={month > first ? () => go(addMonths(month, -1)) : undefined}
      onAfter={month < last ? () => go(addMonths(month, 1)) : undefined}
    >
      <T kind="heading" numberOfLines={1} adjustsFontSizeToFit style={s.month}>{monthText(month)}</T>
    </Stepper>
  );
}

/** The days of a month in weeks. `day`: how one looks, and what it says to somebody who hears the page. With `pick` it can be chosen, `on` is the chosen one. */
export function MonthGrid({ month, busy, day }: { month: string; busy?: boolean; day: (on: string) => { look: ReactNode; says: (string | false | null)[]; pick?: () => void; on?: boolean } }) {
  return (
    <Box style={s.calendar}>
      <View style={s.week} importantForAccessibility="no-hide-descendants">
        {weekdays().map((x) => <T key={x.bit} kind="small" color={c.muted} numberOfLines={1} adjustsFontSizeToFit style={s.head}>{x.name}</T>)}
      </View>
      {monthGrid(month).map((week, i) => (
        <View key={i} style={s.week}>
          {week.map((on, j) => {
            if (!on) return <View key={j} style={s.day} />;
            const { look, says, pick, on: chosen } = day(on);
            const label = [dayText(on), ...says].filter(Boolean).join(", ");
            return pick ? <Pressable key={j} style={s.day} accessibilityRole="radio" accessibilityState={{ checked: !!chosen }} accessibilityLabel={label} onPress={pick}>{look}</Pressable>
              : <View key={j} style={s.day} accessible accessibilityLabel={label}>{look}</View>;
          })}
        </View>
      ))}
      {busy && <View style={s.busy}><ActivityIndicator color={c.ink} size="large" /></View>}
    </Box>
  );
}

/** Sunday, 08/11/2026, or from when to when */
export function Dates({ from, to }: { from: string; to: string }) {
  const { t } = useTranslation();
  return <T>{from === to ? `${weekdayText(from)}, ${dayText(from)}` : t("calendar.fromTo", { from: dayText(from), to: dayText(to) })}</T>;
}

const s = StyleSheet.create({
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  month: { fontSize: 24, lineHeight: 38 },
  calendar: { padding: 8, paddingVertical: 14, gap: 6 },
  week: { flexDirection: "row" },
  head: { flex: 1, textAlign: "center", fontSize: 13, fontWeight: "600" },
  day: { flex: 1, alignItems: "center", gap: 2 },
  busy: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
});
