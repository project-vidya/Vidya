import { addDays, dayText, get, localName, withClientId, type Schema, type SchoolCalendar } from "@vidya/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { uuid } from "expo";
import { router } from "expo-router";
import Send from "lucide-react-native/icons/send";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api } from "./api";
import { useCalendar } from "./classes";
import { c } from "./colors";
import { DayField } from "./DayField";
import { useAsk } from "./homework";
import { useChildLeaves, useStudentLeaveError } from "./studentLeave";
import { TopBar } from "./TopBar";
import { Box, Button, Choice, ErrorLine, Field, Loading, Problem, Screen, T } from "./ui";

/** The most days of one request from the app, the server says the same */
const DAYS_MAX = 30;

/** A parent asks for leave of a child: which child, which days, and why. */
export function ChildLeaveForm() {
  const { t } = useTranslation();
  const q = useChildLeaves();
  const calendar = useCalendar();
  return (
    <Screen row={<TopBar />} title={t("leave.apply")}>
      {/* Without the calendar it works too, only no day has a note */}
      {q.data && !calendar.isLoading ? <Form d={q.data} calendar={calendar.data} /> : q.isError ? <Problem error={q.error} retry={() => void q.refetch()} /> : <Loading />}
    </Screen>
  );
}

function Form({ d, calendar }: { d: Schema["MyStudentLeaves"]; calendar?: SchoolCalendar }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const says = useStudentLeaveError();
  const start = d.today < d.first_day ? d.first_day : d.today < d.last_day ? d.today : d.last_day;
  const [chosen, setChild] = useState<number>();
  const [several, setSeveral] = useState(false);
  const [from, setFrom] = useState(start);
  const [last, setLast] = useState(start);
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const sent = useRef<Schema["AskStudentLeave"]>(undefined);

  const children = d.children.filter((x) => x.may_ask);
  // Where there is only one, nobody has to choose
  const child = children.length === 1 ? children[0] : children.find((x) => x.id === chosen);
  const most = addDays(from, DAYS_MAX - 1);
  const end = most < d.last_day ? most : d.last_day;
  const to = several && last > from ? (last < end ? last : end) : from;
  const m = useMutation({
    mutationFn: () => {
      sent.current = withClientId(sent.current, { student_id: child!.id, from_date: from, to_date: to, reason: reason.trim() }, uuid.v4);
      return get(api.POST("/api/v1/me/student-leaves", { body: sent.current }));
    },
    onSettled: () => void client.invalidateQueries({ queryKey: ["studentLeave"] }),
  });
  const { question, free } = useAsk(!m.isSuccess && (!!reason.trim() || chosen !== undefined || several || from !== start), m.isPending);
  // Given here and not above: it is not called once this page is gone, and a late answer must not close another one
  const send = () => m.mutate(undefined, { onSuccess: () => { free(); router.back(); } });
  /** A change after an answer: what the answer said does not hold any more. Nothing changes while it is on its way */
  const edit = <V,>(set: (v: V) => void) => (v: V) => { if (m.isPending) return; if (m.isError) m.reset(); setMissing(false); set(v); };

  if (!children.length) return <Box><T>{t("home.noChildren")}</T></Box>;
  // The year ended more than a week ago, so there is no day to ask for
  if (d.first_day > d.last_day) return <Box><T>{t("leave.yearOver", { day: dayText(d.last_day) })}</T></Box>;
  const day = { today: d.today, calendar };
  return (
    <>
      <Box>
        <T kind="small" style={s.strong}>{t("studentLeave.child")}</T>
        {children.length === 1 ? <T kind="heading">{localName(child!)}</T> : (
          <View style={s.choices} accessibilityRole="radiogroup">
            {children.map((x) => <Choice key={x.id} text={localName(x)} on={x === child} onPress={() => edit(setChild)(x.id)} />)}
          </View>
        )}
      </Box>
      <Box>
        <View style={s.choices} accessibilityRole="radiogroup">
          <Choice text={t("leave.oneDay")} on={!several} onPress={() => edit(setSeveral)(false)} />
          <Choice text={t("leave.severalDays")} on={several} onPress={() => edit(setSeveral)(true)} />
        </View>
        <DayField {...day} label={t(several ? "leave.from" : "leave.day")} on={from} first={d.first_day} last={d.last_day} choose={edit(setFrom)} />
        {several && <DayField {...day} label={t("leave.to")} on={to} first={from} last={end} choose={edit(setLast)} />}
        <T kind="small" color={c.muted}>{t("studentLeave.limit")}</T>
      </Box>
      <Box>
        <Field label={t("studentLeave.reason")} help={t("studentLeave.reasonHelp")} value={reason} onChangeText={edit(setReason)} maxLength={500} autoCapitalize="sentences" autoCorrect multiline style={s.long} />
      </Box>
      <ErrorLine error={missing ? t(child ? "studentLeave.reasonMissing" : "studentLeave.child") : says(m.error)} />
      <Button icon={Send} text={t("leave.send")} busy={m.isPending} onPress={() => (child && reason.trim() ? send() : setMissing(true))} />
      {question}
    </>
  );
}

const s = StyleSheet.create({
  strong: { fontWeight: "600" },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  long: { minHeight: 110, textAlignVertical: "top" },
});
