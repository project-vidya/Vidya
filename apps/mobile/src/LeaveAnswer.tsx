import { aroundLeave, get, number, when, type Schema } from "@vidya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import Check from "lucide-react-native/icons/check";
import X from "lucide-react-native/icons/x";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api } from "./api";
import { c } from "./colors";
import { Status, What, useLeaveError } from "./leave";
import { TopBar } from "./TopBar";
import { Box, Button, ErrorLine, Field, Heading, Loading, Problem, Screen, T, usePull } from "./ui";

type Detail = Schema["StaffLeaveDetail"];

/** One request, with what somebody needs to know before the answer. */
export function LeaveAnswer({ id }: { id: number }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const says = useLeaveError();
  const q = useQuery({ queryKey: ["leave", "one", id], queryFn: () => get(api.GET("/api/v1/staff-leaves/{id}", { params: { path: { id } } })), staleTime: 0 });
  const m = useMutation({
    mutationFn: ({ approve, note, seen }: Schema["DecideLeave"]) => get(api.PUT("/api/v1/staff-leaves/{id}/decision", { params: { path: { id } }, body: { approve, note: note || null, seen } })),
    // Also after an error: somebody else may have answered, or only the answer of the server was lost
    onSettled: () => client.invalidateQueries({ queryKey: ["leave"] }),
  });
  const d = q.data;
  const decide = (approve: boolean, note: string) => m.mutate({ approve, note, seen: d!.version }, {
    // After an approval the lessons are said before the page closes
    onSuccess: () => { if (!approve || !d!.lessons) router.back(); },
  });
  return (
    <Screen row={<TopBar />} title={t("nav.staffLeave")} refreshControl={usePull(q.refetch)}>
      {q.isPending ? <Loading /> : !d ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          <Box>
            <View>
              <T kind="heading">{d.name}</T>
              {!!d.job_title && <T color={c.muted}>{d.job_title}</T>}
            </View>
            <Status status={d.status} />
            <What leave={d} />
            <T>{d.reason}</T>
            <T kind="small" color={c.muted}>{t("leave.askedAt", { at: when(d.created_at) })}</T>
          </Box>
          {d.status === "PENDING" && <Facts d={d} />}
          {!!d.decided_by && !!d.decided_at && (
            <Box>
              <T kind="small" color={c.muted}>{d.decided_by}, {when(d.decided_at)}</T>
              {!!d.note && <T kind="strong">{d.note}</T>}
            </Box>
          )}
          {d.status === "APPROVED" && !!d.lessons && <Box><T kind="strong">{t("leavePanel.lessons")}: {number(d.lessons)}</T><T>{t("leave.lessonsInPanel")}</T></Box>}
          <ErrorLine error={says(m.error)} />
          {d.may_decide && <Decide d={d} busy={m.isPending} onDecide={decide} onEdit={() => { if (m.isError) m.reset(); }} />}
        </>
      )}
    </Screen>
  );
}

function Facts({ d }: { d: Detail }) {
  const { t } = useTranslation();
  const around = aroundLeave(d.balance, d);
  const line = (name: string, n: number) => <View style={s.line} accessible><T style={s.fill}>{name}</T><T kind="number">{number(n)}</T></View>;
  return (
    <Box>
      {around ? (
        <>
          {line(t("leavePanel.leftNow"), around.before)}
          {line(t("leavePanel.leftAfter"), around.after)}
          {around.others > 0 && line(t("leavePanel.othersWait"), around.others)}
          {around.after < 0 && <T kind="strong">{t("leavePanel.tooMany")}</T>}
        </>
      ) : <T>{t("leave.noLimit")}</T>}
      {!d.days && <T kind="strong">{t("error.leave_no_days")}</T>}
      {d.lessons != null && line(t("leavePanel.lessons"), d.lessons)}
      <View style={s.away} accessible>
        <T kind="small" color={c.muted}>{t("leavePanel.alsoAway")}</T>
        <T kind="strong">{d.away.length ? d.away.map((p) => p.name).join(", ") : t("leavePanel.nobody")}</T>
      </View>
    </Box>
  );
}

function Decide({ d, busy, onDecide, onEdit }: { d: Detail; busy: boolean; onDecide: (approve: boolean, note: string) => void; onEdit: () => void }) {
  const { t } = useTranslation();
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  // The server would refuse these two
  const cannot = !d.days || (aroundLeave(d.balance, d)?.after ?? 0) < 0;
  const text = note.trim();
  return (
    <View style={s.part}>
      <Heading>{t("leave.answer")}</Heading>
      <Field
        label={t("leavePanel.note")} help={t("leavePanel.noteHelp")} value={note} maxLength={300} autoCapitalize="sentences" autoCorrect multiline style={s.long} editable={!busy}
        onChangeText={(x) => { setNote(x); setMissing(false); onEdit(); }}
      />
      <ErrorLine error={missing ? t("leavePanel.noteNeeded") : null} />
      {!cannot && <Button icon={Check} text={t("leavePanel.approve")} busy={busy} onPress={() => onDecide(true, text)} />}
      <Button kind="quiet" icon={X} text={t("leavePanel.refuse")} busy={busy} onPress={() => (text ? onDecide(false, text) : setMissing(true))} />
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  part: { gap: 14 },
  line: { flexDirection: "row", alignItems: "center", gap: 14 },
  away: { borderTopWidth: 1, borderColor: c.line, paddingTop: 12 },
  long: { minHeight: 90, textAlignVertical: "top" },
});
