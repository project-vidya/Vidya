import { get, localName, number, when, type LeaveBalance, type Schema } from "@vidya/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import Plus from "lucide-react-native/icons/plus";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api } from "./api";
import { c } from "./colors";
import { icons } from "./icons";
import { Status, What, useLeaveError, useMine } from "./leave";
import { TopBar } from "./TopBar";
import { Box, Button, ErrorLine, Heading, Loading, Picture, Popup, Problem, Rows, Screen, T, usePull } from "./ui";

/** How much leave I have, and what became of my requests. */
export function MyLeave({ top }: { top: ReactNode }) {
  const { t } = useTranslation();
  const q = useMine();
  const [back, setBack] = useState<Schema["MyLeave"] | null>(null);
  const d = q.data;
  const kinds = d?.balance.some((b) => b.is_active);
  return (
    <Screen row={<TopBar />} title={t("home.myLeave")} refreshControl={usePull(q.refetch)}>
      {top}
      {q.isPending ? <Loading /> : !d ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          {kinds && <Button icon={Plus} text={t("leave.apply")} onPress={() => router.push({ pathname: "/my-leave", params: { form: "new" } })} />}
          {!kinds && !d.leaves.length ? (
            <View style={s.empty}>
              <Picture of={icons.myLeave} style={s.big} />
              <T kind="heading" style={s.center}>{t("leave.noKinds")}</T>
              <T color={c.muted} style={s.center}>{t("leave.noKindsText")}</T>
            </View>
          ) : (
            <>
              {d.balance.length > 0 && (
                <View style={s.part}>
                  <Heading>{t("leave.balance")}</Heading>
                  <Rows>{d.balance.map((b) => <Balance key={b.type_id} b={b} />)}</Rows>
                </View>
              )}
              <View style={s.part}>
                <Heading>{t("leave.requests")}</Heading>
                {d.leaves.length ? d.leaves.map((l) => <Request key={l.id} l={l} onBack={() => setBack(l)} />) : <T>{t("leave.none")}</T>}
              </View>
            </>
          )}
        </>
      )}
      {back && <TakeBack key={back.id} l={back} onClose={() => setBack(null)} />}
    </Screen>
  );
}

/** The number that counts stands on the right: what can still be asked for */
function Balance({ b }: { b: LeaveBalance }) {
  const { t } = useTranslation();
  const small = [b.has != null && t("leave.hasN", { n: number(b.has) }), t("leave.usedN", { n: number(b.used) }), b.waiting > 0 && t("leave.waitingN", { n: number(b.waiting) })];
  return (
    <View style={s.row} accessible>
      <View style={s.fill}>
        <T kind="strong">{localName(b)}</T>
        <T kind="small" color={c.muted}>{small.filter(Boolean).join(", ")}</T>
      </View>
      <View style={s.left}>
        {b.left == null ? <T kind="small" style={s.right}>{t("leave.noLimit")}</T> : <><T kind="number">{number(b.left)}</T><T kind="small" color={c.muted}>{t("leave.left")}</T></>}
      </View>
    </View>
  );
}

function Request({ l, onBack }: { l: Schema["MyLeave"]; onBack: () => void }) {
  const { t } = useTranslation();
  return (
    <Box>
      <Status status={l.status} />
      <What leave={l} />
      <T>{l.reason}</T>
      {!!l.note && (
        <View style={s.note} accessible>
          <T kind="small" color={c.muted}>{t("leave.officeWrote")}</T>
          <T kind="strong">{l.note}</T>
        </View>
      )}
      <T kind="small" color={c.muted}>{t("leave.askedAt", { at: when(l.created_at) })}</T>
      {l.may_cancel && <Button kind="quiet" text={t("leave.takeBack")} onPress={onBack} />}
    </Box>
  );
}

function TakeBack({ l, onClose }: { l: Schema["MyLeave"]; onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const says = useLeaveError();
  const m = useMutation({
    mutationFn: () => get(api.PUT("/api/v1/me/leaves/{id}/cancel", { params: { path: { id: l.id } } })),
    onSettled: () => void client.invalidateQueries({ queryKey: ["leave"] }),
  });
  return (
    <Popup open title={t("leave.takeBackSure")} onClose={() => !m.isPending && onClose()}>
      <What leave={l} />
      <T>{t(l.status === "APPROVED" ? "leave.takeBackApproved" : "leave.takeBackText")}</T>
      <ErrorLine error={says(m.error)} />
      <Button kind="danger" text={t("leave.takeBack")} busy={m.isPending} onPress={() => m.mutate(undefined, { onSuccess: onClose })} />
      <Button kind="quiet" text={t("leave.keep")} onPress={() => !m.isPending && onClose()} />
    </Popup>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  center: { textAlign: "center" },
  right: { textAlign: "right", fontWeight: "600" },
  part: { gap: 14 },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 68, paddingHorizontal: 20, paddingVertical: 10 },
  left: { alignItems: "flex-end", minWidth: 64, maxWidth: 110 },
  note: { borderLeftWidth: 3, borderColor: c.ink, paddingLeft: 12 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 20 },
  big: { width: 96, height: 96 },
});
