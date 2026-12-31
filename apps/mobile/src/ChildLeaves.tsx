import { get, localName, when, type Schema } from "@vidya/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import Plus from "lucide-react-native/icons/plus";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api } from "./api";
import { c } from "./colors";
import { Status } from "./leave";
import { LeaveDays, useChildLeaves, useStudentLeaveError } from "./studentLeave";
import { TopBar } from "./TopBar";
import { Box, Button, ErrorLine, Heading, Loading, Popup, Problem, Screen, T, usePull } from "./ui";

type Leave = Schema["FamilyLeave"];

/** The leave of my children, or for a student the own one, and what became of it. */
export function ChildLeaves({ top }: { top: ReactNode }) {
  const { t } = useTranslation();
  const q = useChildLeaves();
  const [back, setBack] = useState<Leave | null>(null);
  const d = q.data;
  return (
    <Screen row={<TopBar />} title={t("studentLeave.title")} refreshControl={usePull(q.refetch)}>
      {top}
      {q.isPending ? <Loading /> : !d ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          {d.children.some((x) => x.may_ask) && <Button icon={Plus} text={t("leave.apply")} onPress={() => router.push({ pathname: "/student-leave", params: { form: "new" } })} />}
          {!d.children.length && <Box><T>{t("home.noChildren")}</T></Box>}
          {d.children.map((child) => (
            <View key={child.id} style={s.part}>
              <Heading>{localName(child)}</Heading>
              {child.leaves.length ? child.leaves.map((l) => <Request key={l.id} l={l} onBack={() => setBack(l)} />) : <T>{t("studentLeave.none")}</T>}
            </View>
          ))}
        </>
      )}
      {back && <TakeBack key={back.id} l={back} onClose={() => setBack(null)} />}
    </Screen>
  );
}

/** The login of a student gets no reason and no note */
function Request({ l, onBack }: { l: Leave; onBack: () => void }) {
  const { t } = useTranslation();
  return (
    <Box>
      <Status status={l.status} />
      <LeaveDays leave={l} />
      {!!l.reason && <T>{l.reason}</T>}
      {!!l.note && (
        <View style={s.note} accessible>
          <T kind="small" color={c.muted}>{t("studentLeave.schoolWrote")}</T>
          <T kind="strong">{l.note}</T>
        </View>
      )}
      <T kind="small" color={c.muted}>{t("leave.askedAt", { at: when(l.created_at) })}</T>
      {l.may_take_back && <Button kind="quiet" text={t("leave.takeBack")} onPress={onBack} />}
    </Box>
  );
}

function TakeBack({ l, onClose }: { l: Leave; onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const says = useStudentLeaveError();
  const m = useMutation({
    mutationFn: () => get(api.PUT("/api/v1/me/student-leaves/{id}/cancel", { params: { path: { id: l.id } } })),
    onSettled: () => void client.invalidateQueries({ queryKey: ["studentLeave"] }),
  });
  return (
    <Popup open title={t("leave.takeBackSure")} onClose={() => !m.isPending && onClose()}>
      <LeaveDays leave={l} />
      <T>{t(l.status === "APPROVED" ? "studentLeave.takeBackApproved" : "leave.takeBackText")}</T>
      <ErrorLine error={says(m.error)} />
      <Button kind="danger" text={t("leave.takeBack")} busy={m.isPending} onPress={() => m.mutate(undefined, { onSuccess: onClose })} />
      <Button kind="quiet" text={t("leave.keep")} onPress={() => !m.isPending && onClose()} />
    </Popup>
  );
}

const s = StyleSheet.create({
  part: { gap: 14 },
  note: { borderLeftWidth: 3, borderColor: c.ink, paddingLeft: 12 },
});
