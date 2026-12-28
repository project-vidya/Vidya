import { addDays, clock, indiaDay, number, openEntry, refusedEntry, when, type DaySection } from "@vidya/shared";
import { router } from "expo-router";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import CircleAlert from "lucide-react-native/icons/circle-alert";
import CloudUpload from "lucide-react-native/icons/cloud-upload";
import WifiOff from "lucide-react-native/icons/wifi-off";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { RefreshControl, StyleSheet, View } from "react-native";
import { useAttendance, useDay, useToday } from "./attendance";
import { c } from "./colors";
import { icons } from "./icons";
import { Stepper } from "./marks";
import { DayTitle } from "./Section";
import { may, useMe } from "./session";
import { TopBar } from "./TopBar";
import { Notes } from "./Unsent";
import { ErrorLine, Heading, Loading, Picture, Press, Problem, Rows, Screen, T } from "./ui";

/** The sections of a day, those that nobody has marked first. For teachers with several, and for the office. */
export function Classes({ top }: { top?: ReactNode }) {
  const { t } = useTranslation();
  const today = useToday();
  const [picked, setPicked] = useState<string | null>(null);
  const [pulled, setPulled] = useState(false);
  const on = picked ?? today;
  const q = useDay(on);
  const known = useDay(today).data;
  const first = (q.data ?? known)?.year_starts_on;
  const go = (next: string) => setPicked(next === today ? null : next);
  const refresh = async () => {
    setPulled(true);
    await q.refetch();
    setPulled(false);
  };
  const sections = q.data?.sections ?? [];
  const open = sections.filter((s) => !s.saved);
  const marked = sections.filter((s) => s.saved);
  return (
    <Screen
      row={<TopBar />} title={t("home.attendance")}
      refreshControl={<RefreshControl refreshing={pulled} onRefresh={() => void refresh()} colors={[c.white]} progressBackgroundColor={c.ink} tintColor={c.white} />}
    >
      {top}
      {!!(known?.sections.length || sections.length) && (
        <Stepper
          before={t("attendance.dayBefore")} after={t("attendance.dayAfter")}
          onBefore={first && on > first ? () => go(addDays(on, -1)) : undefined}
          onAfter={on < today ? () => go(addDays(on, 1)) : undefined}
        >
          <DayTitle on={on} today={on === today} />
        </Stepper>
      )}
      <Notes />
      {q.isPending ? <Loading /> : !q.data ? <Problem error={q.error} retry={() => void q.refetch()} /> : !sections.length ? <NoClass /> : (
        <>
          {q.data.kept && !q.isPlaceholderData && (
            <View style={s.line}><WifiOff size={20} color={c.ink} /><T kind="small" style={s.fill}>{t("attendance.keptList")}</T></View>
          )}
          <ErrorLine error={q.error} />
          {!marked.length && <T color={c.muted}>{t("attendance.holiday")}</T>}
          {open.length > 0 && <Part title={`${t("attendance.notMarked")}: ${number(open.length)}`} list={open} on={on} />}
          {marked.length > 0 && <Part title={`${t("attendance.marked")}: ${number(marked.length)}`} list={marked} on={on} />}
        </>
      )}
    </Screen>
  );
}

function Part({ title, list, on }: { title: string; list: DaySection[]; on: string }) {
  return (
    <View style={s.part}>
      <Heading>{title}</Heading>
      <Rows>{list.map((x) => <Line key={x.section_id} section={x} on={on} />)}</Rows>
    </View>
  );
}

function Line({ section: x, on }: { section: DaySection; on: string }) {
  const { t } = useTranslation();
  const { entries } = useAttendance();
  const place = { section_id: x.section_id, on };
  const Icon = refusedEntry(entries, place) ? CircleAlert : openEntry(entries, place) ? CloudUpload : null;
  const at = x.saved && (indiaDay(Date.parse(x.saved.at)) === on ? clock(x.saved.at) : when(x.saved.at));
  const small = Icon === CircleAlert ? t("attendance.look") : Icon ? t("attendance.onPhone") : x.saved ? t("attendance.markedBy", { at, by: x.saved.by }) : t("attendance.notMarked");
  return (
    <Press onPress={() => router.push({ pathname: "/attendance", params: { section: x.section_id, on } })} style={s.row}>
      <T kind="heading" style={s.label}>{x.class_name}-{x.section_name}</T>
      <View style={s.fill}>
        {x.saved && <T kind="strong">{t("attendance.mark.ABSENT")}: {number(x.counts.absent)}</T>}
        <T kind="small" color={c.muted}>{small}</T>
      </View>
      {Icon && <Icon size={22} color={Icon === CircleAlert ? c.red : c.ink} />}
      <ChevronRight size={20} color={c.muted} />
    </Press>
  );
}

/** A teacher who is no class teacher, or a school without classes */
function NoClass() {
  const { t } = useTranslation();
  const whole = may(useMe(), "SEE_SCHOOL");
  return (
    <View style={s.empty}>
      <Picture of={icons.attendance} style={s.big} />
      <T kind="heading" style={s.center}>{t(whole ? "attendance.noSections" : "attendance.noClass")}</T>
      <T color={c.muted} style={s.center}>{t(whole ? "attendance.noSectionsText" : "attendance.noClassText")}</T>
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  center: { textAlign: "center" },
  part: { gap: 14 },
  line: { flexDirection: "row", alignItems: "center", gap: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 68, paddingHorizontal: 18, paddingVertical: 10 },
  label: { minWidth: 64 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 20 },
  big: { width: 96, height: 96 },
});
