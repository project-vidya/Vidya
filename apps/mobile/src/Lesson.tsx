import { dayText, localName, timeText, type Period, type ShownLesson } from "@vidya/shared";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { c } from "./colors";
import { Press, T, black } from "./ui";

/** One period. The one that is on now is black, one taken for somebody else has a thick edge. In the own week of a teacher the class comes first, else the subject. `on`: the next day with this weekday. With `onPress` it leads to the class. `today`: under a heading that says so, without the day once more. */
export function LessonLine({ period, lesson, on, own, now, today, onPress }: { period: Period; lesson?: ShownLesson; on: string; own: boolean; now: boolean; today?: boolean; onPress?: () => void }) {
  const { t } = useTranslation();
  const [color, muted] = now ? [c.white, c.line] : [c.ink, c.muted];
  const subject = lesson && localName({ name: lesson.subject, name_hi: lesson.subject_hi });
  const big = !lesson ? t("timetable.free") : own ? t("attendance.of", { label: `${lesson.class_name}-${lesson.section_name}` }) : subject;
  const small = !lesson ? [period.name] : [own ? subject : (lesson.teacher ?? t("timetable.noTeacher")), lesson.room && t("timetable.room", { room: lesson.room })];
  const inside = (
    <>
      <View style={s.time}>
        <T kind="small" color={color} style={s.start}>{timeText(period.starts_at)}</T>
        <T kind="small" color={muted}>{timeText(period.ends_at)}</T>
      </View>
      <View style={s.fill}>
        <T kind="strong" color={lesson ? color : muted}>{big}</T>
        <T kind="small" color={muted}>{small.filter(Boolean).join(", ")}</T>
        {lesson?.instead_of && <T kind="small" color={color} style={s.start}>{t("timetable.insteadOf", { name: lesson.instead_of })}{!today && `, ${dayText(on)}`}</T>}
        {lesson?.covered_by && <T kind="small" color={color} style={s.start}>{t("timetable.coveredBy", { name: lesson.covered_by, day: dayText(on) })}</T>}
      </View>
      {now && <View style={s.sign}><T kind="small" style={s.signText}>{t("timetable.now")}</T></View>}
      {onPress && <ChevronRight size={20} color={muted} />}
    </>
  );
  const look = [s.row, now ? [black, s.now] : lesson?.instead_of && s.taken];
  return onPress ? <Press onPress={onPress} style={look}>{inside}</Press> : <View style={look} accessible>{inside}</View>;
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 68, marginHorizontal: 8, paddingHorizontal: 12, paddingVertical: 8 },
  now: { borderRadius: 22 },
  taken: { borderRadius: 22, borderCurve: "continuous", borderWidth: 3, borderColor: c.ink },
  time: { width: 72 },
  start: { fontWeight: "600" },
  sign: { backgroundColor: c.white, borderRadius: 12, paddingHorizontal: 10 },
  signText: { fontSize: 13, lineHeight: 24, fontWeight: "700" },
});
