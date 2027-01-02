import { dayText, get, localName, type Schema } from "@vidya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api } from "@/api";
import { c } from "@/colors";
import { PtmSetup } from "@/PtmSetup";
import { useChild } from "@/session";
import { TopBar } from "@/TopBar";
import { Box, Button, Choice, ErrorLine, Heading, Loading, Popup, Problem, Screen, T, black, usePull } from "@/ui";

// The PTMs of my children, with the times to book with the class teacher; with `section` the class teacher's page to set one up
// (`PtmSetup`). Plan and rules: docs/PTM.md

type Child = Schema["ChildPtms"];
type Ptm = Schema["FamilyPtm"];
type Slot = Schema["PtmSlot"];

const useMine = () => useQuery({ queryKey: ["ptm", "mine"], queryFn: () => get(api.GET("/api/v1/me/ptm")) });

export default function PtmPage() {
  const { section } = useLocalSearchParams<{ section?: string }>();
  return section ? <PtmSetup section={Number(section)} /> : <Family />;
}

function Family() {
  const { t } = useTranslation();
  const q = useMine();
  const [picked, setPicked] = useChild();
  const d = q.data;
  const child = d?.find((x) => x.id === picked) ?? d?.[0];
  return (
    <Screen row={<TopBar />} title={t("ptm.title")} refreshControl={usePull(q.refetch)}>
      {q.isPending ? <Loading /> : !d ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <>
          <ErrorLine error={q.error} />
          {d.length > 1 && (
            <View style={s.choices} accessibilityRole="radiogroup">
              {d.map((x) => <Choice key={x.id} text={localName(x)} on={x.id === child?.id} onPress={() => setPicked(x.id)} />)}
            </View>
          )}
          {!child ? <Box><T>{t("home.noChildren")}</T></Box> : <OfChild key={child.id} child={child} />}
        </>
      )}
    </Screen>
  );
}

function OfChild({ child }: { child: Child }) {
  const { t } = useTranslation();
  if (!child.section) return <Box><T>{t("ptm.noClass", { name: localName(child) })}</T></Box>;
  if (!child.ptms.length) return <Box><T>{t("ptm.nothing")}</T></Box>;
  return <>{child.ptms.map((p) => <Meeting key={p.id} child={child} p={p} />)}</>;
}

function Meeting({ child, p }: { child: Child; p: Ptm }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [asked, setAsked] = useState<{ at: string; back: boolean } | null>(null);
  const m = useMutation({
    mutationFn: ({ at, back }: { at: string; back: boolean }) => back
      ? get(api.PUT("/api/v1/me/ptm/{id}/take-back", { params: { path: { id: p.id } }, body: { student_id: child.id } }))
      : get(api.POST("/api/v1/me/ptm/{id}/bookings", { params: { path: { id: p.id } }, body: { student_id: child.id, slot_at: at } })),
    // Also after `slot_taken`: the grid then shows who was quicker
    onSettled: () => void client.invalidateQueries({ queryKey: ["ptm", "mine"] }),
  });
  const cancelled = p.state === "CANCELLED";
  const teacher = p.class_teacher ?? t("ptm.noTeacher");
  return (
    <View style={s.part}>
      <Heading>{t(p.whole_school ? "ptm.wholeTitle" : "ptm.classTitle")}</Heading>
      <Box>
        <T kind="heading">{dayText(p.on_date)}</T>
        <T kind="strong">{t("ptm.times", { from: p.starts_at, to: p.ends_at })}</T>
        <T>{t("ptm.withTeacher", { name: teacher })}</T>
        <T color={c.muted}>{p.room ? t("ptm.roomLine", { room: p.room }) : t("ptm.ownRoom")}</T>
        {!!p.note && <View style={s.note}><T>{p.note}</T></View>}
        {cancelled && <T kind="strong">{t("ptm.cancelledLine")}</T>}
        {!cancelled && p.slot_minutes == null && <T kind="strong">{t("ptm.comeAny")}</T>}
        {!cancelled && p.booked && <T kind="strong">{t("ptm.yourTime", { time: p.booked })}</T>}
        {!cancelled && p.slot_minutes != null && !p.open && <T color={c.muted}>{t("ptm.closed")}</T>}
      </Box>
      {!cancelled && p.slot_minutes != null && (
        <>
          {p.open && !p.booked && <T kind="small" style={s.strong}>{t("ptm.pick")}</T>}
          <View style={s.slots}>
            {p.slots.map((x) => <SlotButton key={x.at} slot={x} onPress={p.open && !p.booked && x.state === "FREE" ? () => setAsked({ at: x.at, back: false }) : undefined} />)}
          </View>
          <ErrorLine error={m.error} />
          {p.open && p.booked && <Button kind="quiet" text={t("ptm.takeBack")} onPress={() => setAsked({ at: p.booked!, back: true })} />}
        </>
      )}
      {asked && (
        <Popup open title={t(asked.back ? "ptm.takeBackAsk" : "ptm.bookAsk", { time: asked.at })} onClose={() => !m.isPending && setAsked(null)}>
          {!asked.back && <T>{t("ptm.bookAskText", { name: teacher })}</T>}
          <Button
            kind={asked.back ? "danger" : "main"} text={t(asked.back ? "ptm.takeBack" : "ptm.free")} busy={m.isPending}
            onPress={() => m.mutate(asked, { onSettled: () => setAsked(null) })}
          />
          <Button kind="quiet" text={t("ptm.keep")} onPress={() => !m.isPending && setAsked(null)} />
        </Popup>
      )}
    </View>
  );
}

/** A time: free ones can be pressed, a taken one is dashed, the own one black. */
function SlotButton({ slot, onPress }: { slot: Slot; onPress?: () => void }) {
  const { t } = useTranslation();
  if (onPress) return <Choice text={`${slot.at} · ${t("ptm.free")}`} on={false} onPress={onPress} />;
  // Free, but booking is closed for this child: only the time
  const word = slot.state === "YOURS" ? t("ptm.yours") : slot.state === "TAKEN" ? t("ptm.taken") : null;
  const text = word ? `${slot.at} · ${word}` : slot.at;
  return (
    <View style={[s.slot, slot.state === "YOURS" ? black : slot.state === "TAKEN" ? s.taken : s.closed]} accessible accessibilityLabel={text}>
      <T kind="strong" color={slot.state === "YOURS" ? c.white : c.muted}>{text}</T>
    </View>
  );
}

const s = StyleSheet.create({
  part: { gap: 14 },
  strong: { fontWeight: "600" },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  slots: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  slot: { minHeight: 48, borderRadius: 24, borderCurve: "continuous", paddingHorizontal: 18, justifyContent: "center" },
  taken: { borderWidth: 1.5, borderStyle: "dashed", borderColor: c.field },
  closed: { borderWidth: 1.5, borderColor: c.line },
  note: { borderLeftWidth: 3, borderColor: c.ink, paddingLeft: 12 },
});
