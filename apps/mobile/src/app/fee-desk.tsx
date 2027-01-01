import { dayText, get, localName, number, paymentKey, rupees, type Schema } from "@vidya/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { api } from "@/api";
import { c } from "@/colors";
import { TopBar } from "@/TopBar";
import { Box, Button, ErrorLine, Field, Heading, Loading, Popup, Problem, Rise, Screen, T, usePull } from "@/ui";

// The fee desk on the phone, for who takes fees: who has to pay, Take cash with a receipt, and Remind. Cheques, UPI, bank transfers,
// concessions and reversals are on the panel. Plan: docs/FEES.md

type Row = Schema["DueStudent"];

const load = (q: string) => get(api.GET("/api/v1/fee-dues", { params: { query: { q: q || undefined, size: 50 } } }));

export default function FeeDesk() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [taking, setTaking] = useState<Row | null>(null);
  const [said, setSaid] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const q = useQuery({ queryKey: ["fees", "desk", search], queryFn: () => load(search.trim()) });
  const done = (text: string) => {
    setSaid(text);
    void client.invalidateQueries({ queryKey: ["fees"] });
  };
  const remind = async (r: Row) => {
    setBusy(r.student_id);
    setError(null);
    try {
      const a = await get(api.POST("/api/v1/fee-reminders", { body: { student_ids: [r.student_id] } }));
      done(t(a.parents ? "fees.remindedOf" : a.already ? "fees.alreadyReminded" : "fees.nobodyToRemind", { name: localName(r) }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Screen row={<TopBar />} title={t("homes.fees")} refreshControl={usePull(q.refetch)}>
      <Field label={t("fees.search")} value={search} onChangeText={setSearch} returnKeyType="search" />
      {said !== "" && <Box><T kind="strong">{said}</T></Box>}
      <ErrorLine error={error} />
      {q.isPending ? <Loading /> : !q.data ? <Problem error={q.error} retry={() => void q.refetch()} /> : (
        <View style={s.part}>
          <Heading>{t("fees.whoHasToPay", { n: number(q.data.total) })}</Heading>
          {q.data.rows.length ? q.data.rows.map((r, i) => (
            <Rise key={r.student_id} at={Math.min(i, 6)}>
              <Box style={s.row}>
                <View style={s.line}>
                  <View style={s.fill}>
                    <T kind="strong">{localName(r)}</T>
                    <T kind="small" color={c.muted}>{r.section_name}{r.to_pay.last_day ? ` · ${t(r.to_pay.late ? "fees.wasDue" : "fees.dueBy", { date: dayText(r.to_pay.last_day) })}` : ""}</T>
                  </View>
                  <T kind="strong">{rupees(r.to_pay.now)}</T>
                </View>
                <View style={s.buttons}>
                  <View style={s.fill}><Button text={t("fees.takeCash")} onPress={() => { setSaid(""); setTaking(r); }} /></View>
                  <View style={s.fill}><Button kind="quiet" text={r.reminded_today ? t("fees.remindedToday") : t("fees.remind")} busy={busy === r.student_id} onPress={() => void remind(r)} /></View>
                </View>
              </Box>
            </Rise>
          )) : <Box><T color={c.muted}>{t("fees.nothingDue")}</T></Box>}
        </View>
      )}
      {taking && <TakeCash key={taking.student_id} row={taking} onClose={() => setTaking(null)} onDone={(text) => { setTaking(null); done(text); }} />}
    </Screen>
  );
}

/** One payment in cash. The key stays the same however often it is sent, so a lost answer never records it twice. */
function TakeCash({ row: r, onClose, onDone }: { row: Row; onClose: () => void; onDone: (said: string) => void }) {
  const { t } = useTranslation();
  const [key] = useState(paymentKey);
  const [amount, setAmount] = useState(String(r.to_pay.now));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const take = async () => {
    const rupeesTaken = Number(amount.replace(/,/g, "").trim());
    if (!amount.trim() || !Number.isFinite(rupeesTaken) || rupeesTaken <= 0) {
      setError(t("error.amount_wrong"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const receipt = await get(api.POST("/api/v1/fee-payments", { body: { student_id: r.student_id, amount: rupeesTaken, mode: "CASH", idempotency_key: key } }));
      onDone(t("fees.cashTaken", { amount: rupees(receipt.amount), name: localName(r), no: receipt.receipt_no }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Popup open title={t("fees.takeCashOf", { name: localName(r) })} onClose={onClose}>
      <T color={c.muted}>{t("fees.toPayNow", { amount: rupees(r.to_pay.now) })}</T>
      <Field label={t("fees.amount")} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
      <ErrorLine error={error} />
      <Button text={t("fees.takeYes")} busy={busy} onPress={() => void take()} />
      <Button kind="quiet" text={t("app.cancel")} onPress={onClose} />
    </Popup>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  part: { gap: 12 },
  row: { gap: 12 },
  line: { flexDirection: "row", alignItems: "center", gap: 12 },
  buttons: { flexDirection: "row", gap: 10 },
});
