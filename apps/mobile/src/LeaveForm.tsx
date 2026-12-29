import { dayText, get, isAsked, isLost, localName, number, yearWith, type Half, type Schema, type SchoolCalendar } from "@vidya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import Send from "lucide-react-native/icons/send";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api } from "./api";
import { c } from "./colors";
import { DayField } from "./DayField";
import { codeOf, useAsk } from "./homework";
import { loadMine, useLeaveError, useMine } from "./leave";
import { useMe, uses } from "./session";
import { TopBar } from "./TopBar";
import { Box, Button, Choice, ErrorLine, Field, Loading, Problem, Screen, T } from "./ui";

/** Ask for leave: which kind, which days, and why. */
export function LeaveForm() {
  const { t } = useTranslation();
  const q = useMine();
  const calendar = useQuery({ queryKey: ["calendar", "whole"], queryFn: () => get(api.GET("/api/v1/calendar")), enabled: uses(useMe(), "CALENDAR") });
  return (
    <Screen row={<TopBar />} title={t("leave.apply")}>
      {/* Without the calendar it works too, only no day has a note */}
      {q.data && !calendar.isLoading ? <Form d={q.data} calendar={calendar.data} /> : q.isError ? <Problem error={q.error} retry={() => void q.refetch()} /> : <Loading />}
    </Screen>
  );
}

function Form({ d, calendar }: { d: Schema["MyLeaves"]; calendar?: SchoolCalendar }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const says = useLeaveError();
  // On these days there is a school year. Between two of them the last day of the old one can still be asked for
  const lastDay = d.years.at(-1)?.ends_on ?? d.today;
  const start = d.today < lastDay ? d.today : lastDay;
  const [kindId, setKind] = useState<number>();
  const [several, setSeveral] = useState(false);
  const [from, setFrom] = useState(start);
  const [last, setLast] = useState(start);
  const [half, setHalf] = useState<Half | null>(null);
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  /** No answer came to an earlier try, so the server may have it */
  const lost = useRef(false);

  // A leave lies in one school year, and has the days that are left in it
  const year = yearWith(d.years, from);
  const kinds = (year?.balance ?? d.balance).filter((b) => b.is_active);
  // Where there is only one, nobody has to choose
  const kind = kinds.length === 1 ? kinds[0] : kinds.find((b) => b.type_id === kindId);
  const end = year?.ends_on ?? from;
  const to = several && last > from ? (last < end ? last : end) : from;
  const m = useMutation({
    mutationFn: async () => {
      const body = { type_id: kind!.type_id, from_date: from, to_date: to, half: several ? null : half, reason: reason.trim() };
      try {
        await get(api.POST("/api/v1/me/leaves", { body }));
      } catch (e) {
        // The first try has arrived after all, only its answer was lost
        if (lost.current && codeOf(e) === "leave_overlaps" && isAsked((await loadMine()).leaves, body)) return;
        lost.current ||= isLost(e);
        throw e;
      }
    },
    onSettled: () => void client.invalidateQueries({ queryKey: ["leave"] }),
  });
  const { question, free } = useAsk(!m.isSuccess && (!!reason.trim() || kindId !== undefined || several || half !== null || from !== start), m.isPending);
  // Given here and not above: it is not called once this page is gone, and a late answer must not close another one
  const send = () => m.mutate(undefined, { onSuccess: () => { free(); router.back(); } });
  /** A change after an answer: what the answer said does not hold any more. Nothing changes while it is on its way */
  const edit = <V,>(set: (v: V) => void) => (v: V) => { if (m.isPending) return; if (m.isError) m.reset(); setMissing(false); set(v); };

  if (!kinds.length) return <Box><T kind="strong">{t("leave.noKinds")}</T><T>{t("leave.noKindsText")}</T></Box>;
  const day = { today: d.today, calendar };
  return (
    <>
      {d.today > lastDay && <Box><T>{t("leave.yearOver", { day: dayText(lastDay) })}</T></Box>}
      <Box>
        <T kind="small" style={s.strong}>{t("leave.kind")}</T>
        <View style={s.choices} accessibilityRole="radiogroup">
          {kinds.map((b) => <Choice key={b.type_id} text={b.left == null ? localName(b) : `${localName(b)} (${t("leave.leftN", { n: number(b.left) })})`} on={b === kind} onPress={() => edit(setKind)(b.type_id)} />)}
        </View>
      </Box>
      <Box>
        <View style={s.choices} accessibilityRole="radiogroup">
          <Choice text={t("leave.oneDay")} on={!several} onPress={() => edit(setSeveral)(false)} />
          <Choice text={t("leave.severalDays")} on={several} onPress={() => edit(setSeveral)(true)} />
        </View>
        <DayField {...day} label={t(several ? "leave.from" : "leave.day")} on={from} first={d.first_day} last={lastDay} choose={edit(setFrom)} />
        {several ? <DayField {...day} label={t("leave.to")} on={to} first={from} last={end} choose={edit(setLast)} /> : (
          <View style={s.choices} accessibilityRole="radiogroup">
            <Choice text={t("leave.whole")} on={!half} onPress={() => edit(setHalf)(null)} />
            <Choice text={t("leave.half.FIRST")} on={half === "FIRST"} onPress={() => edit(setHalf)("FIRST")} />
            <Choice text={t("leave.half.SECOND")} on={half === "SECOND"} onPress={() => edit(setHalf)("SECOND")} />
          </View>
        )}
        <T kind="small" color={c.muted}>{t(kind?.counts_days_off ? "leave.everyDayCounts" : "leave.daysOffFree")}</T>
      </Box>
      <Box>
        <Field label={t("leave.reason")} help={t("leave.reasonHelp")} value={reason} onChangeText={edit(setReason)} maxLength={500} autoCapitalize="sentences" autoCorrect multiline style={s.long} />
      </Box>
      <ErrorLine error={missing ? t("leave.missing") : says(m.error)} />
      <Button icon={Send} text={t("leave.send")} busy={m.isPending} onPress={() => (kind && reason.trim() ? send() : setMissing(true))} />
      {question}
    </>
  );
}

const s = StyleSheet.create({
  strong: { fontWeight: "600" },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  long: { minHeight: 110, textAlignVertical: "top" },
});
