import { get, localName, number, when, type Schema } from "@vidya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import Check from "lucide-react-native/icons/check";
import X from "lucide-react-native/icons/x";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api } from "./api";
import { c } from "./colors";
import { Status } from "./leave";
import { LeaveDays, useStudentLeaveError } from "./studentLeave";
import { TopBar } from "./TopBar";
import { Box, Button, ErrorLine, Field, Heading, Loading, Problem, Screen, T, usePull } from "./ui";

/** One request. There is no address for one alone, so it is looked up among those of the student. */
export function StudentLeaveAnswer({ id, student }: { id: number; student: number }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const says = useStudentLeaveError();
  const q = useQuery({ queryKey: ["studentLeave", "of", student], queryFn: () => get(api.GET("/api/v1/student-leaves", { params: { query: { student_id: student, size: 100 } } })), staleTime: 0 });
  const m = useMutation({
    mutationFn: (body: Schema["StudentLeaveAnswer"]) => get(api.PUT("/api/v1/student-leaves/{id}/decision", { params: { path: { id } }, body })),
    // Also after an error: somebody else may have answered, or only the answer of the server was lost
    onSettled: () => {
      // An approval changes marks that are there, and who the register shows on leave
      for (const queryKey of [["attendance"], ["classes"]]) void client.invalidateQueries({ queryKey });
      return client.invalidateQueries({ queryKey: ["studentLeave"] });
    },
  });
  const d = q.data?.rows.find((x) => x.id === id);
  const decide = (approve: boolean, note: string) => m.mutate({ approve, note: note || null, version: d!.version }, { onSuccess: () => router.back() });
  return (
    <Screen row={<TopBar />} title={t("studentLeave.title")} refreshControl={usePull(q.refetch)}>
      {q.isPending ? <Loading /> : !q.data ? <Problem error={q.error} retry={() => void q.refetch()} /> : !d ? <Box><T>{t("studentLeave.gone")}</T></Box> : (
        <>
          <ErrorLine error={q.error} />
          <Box>
            <View>
              <T kind="heading">{localName(d)}</T>
              <T color={c.muted}>{t("attendance.of", { label: `${d.class_name}-${d.section_name}` })}</T>
              {d.roll_no != null && <T color={c.muted}>{t("people.roll")}: {number(d.roll_no)}</T>}
            </View>
            <Status status={d.status} />
            <LeaveDays leave={d} />
            <T>{d.reason}</T>
            <T kind="small" color={c.muted}>{t("studentLeave.askedBy", { name: d.asked_by })}</T>
            <T kind="small" color={c.muted}>{t("leave.askedAt", { at: when(d.created_at) })}</T>
          </Box>
          {(!!d.answered_by || !!d.note) && (
            <Box>
              {!!d.answered_by && <T kind="small" color={c.muted}>{d.answered_by}</T>}
              {!!d.note && <T kind="strong">{d.note}</T>}
            </Box>
          )}
          <ErrorLine error={says(m.error)} />
          {d.may_decide && <Decide busy={m.isPending} onDecide={decide} onEdit={() => { if (m.isError) m.reset(); }} />}
        </>
      )}
    </Screen>
  );
}

function Decide({ busy, onDecide, onEdit }: { busy: boolean; onDecide: (approve: boolean, note: string) => void; onEdit: () => void }) {
  const { t } = useTranslation();
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  const text = note.trim();
  return (
    <View style={s.part}>
      <Heading>{t("leave.answer")}</Heading>
      <Field
        label={t("studentLeave.note")} help={t("studentLeave.noteHelp")} value={note} maxLength={300} autoCapitalize="sentences" autoCorrect multiline style={s.long} editable={!busy}
        onChangeText={(x) => { setNote(x); setMissing(false); onEdit(); }}
      />
      <ErrorLine error={missing ? t("leavePanel.noteNeeded") : null} />
      <Button icon={Check} text={t("leavePanel.approve")} busy={busy} onPress={() => onDecide(true, text)} />
      <Button kind="quiet" icon={X} text={t("leavePanel.refuse")} busy={busy} onPress={() => (text ? onDecide(false, text) : setMissing(true))} />
    </View>
  );
}

const s = StyleSheet.create({
  part: { gap: 14 },
  long: { minHeight: 90, textAlignVertical: "top" },
});
