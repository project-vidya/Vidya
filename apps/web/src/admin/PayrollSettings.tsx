import { monthText } from "@vidya/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { AskLeave } from "@/common/AskLeave";
import { Heading } from "@/common/DataTable";
import { Note, today } from "@/common/modules";
import { InWords } from "@/common/RuleInWords";
import { Empty, FormError, Load } from "@/common/states";
import { Button } from "@/components/ui/button";
import { Box } from "./Attendance";
import { AmountField, BackTo, Choices } from "./PayParts";
import { loadRun } from "./Payslips";
import { may, orNothing, useMe, useReload, uses } from "./session";

type Settings = Schema["PayrollSettings"];
export function useSettings() {
  const off = !uses(useMe(), "PAYROLL");
  return useQuery({ queryKey: ["admin", "payroll", "settings", off], queryFn: () => get(school.GET("/api/v1/payroll/settings")).catch(orNothing<Settings | null>(off, null)) });
}

export function PayrollSettingsPage({ off }: { off: boolean }) {
  const { t } = useTranslation();
  const q = useSettings();
  return (
    <>
      <BackTo to="/admin/payroll">{t("payrollPanel.allMonths")}</BackTo>
      <Heading title={t("payrollPanel.settings")} />
      <p className="max-w-prose rounded-xl bg-black p-5 text-white">{t("payrollPanel.accountant")}</p>
      {/* A new form when somebody else has saved: what it starts with is then another one */}
      <Load q={q}>{(d) => (d ? <SettingsForm key={JSON.stringify(d)} now={d} off={off} /> : <Box><Empty title={t("payrollPanel.nothing")} /></Box>)}</Load>
      {!off && <RatesInUse />}
    </>
  );
}

/** As it is typed. `id`: a row that is taken out must not give its text to the next one */
type PtDraft = { id: number; from: string; monthly: string; february: string };
type YesNo = "YES" | "NO";
const PT_ROWS_MAX = 20;

function SettingsForm({ now, off }: { now: Settings; off: boolean }) {
  const { t } = useTranslation();
  const me = useMe();
  const reload = useReload();
  const can = may(me, "APPROVE_PAYROLL") && !off;
  const [pf, setPf] = useState(now.pf);
  const [esi, setEsi] = useState(now.esi);
  const text = (n?: number | null) => (n == null ? "" : String(n));
  const [rows, setRows] = useState<PtDraft[]>(() => now.pt.map((r, id) => ({ id, from: text(r.from), monthly: text(r.monthly), february: text(r.february) })));
  const [nextId, setNextId] = useState(now.pt.length);
  const [fund, setFund] = useState(!!now.welfare);
  const w = now.welfare;
  const [welfare, setWelfare] = useState({ percent: text(w?.percent), max: text(w?.max), employer_times: text(w?.employer_times) });

  const body: Settings = {
    pf, esi,
    pt: rows.map((r) => ({ from: Number(r.from), monthly: Number(r.monthly), february: r.february === "" ? null : Number(r.february) })),
    welfare: fund ? { percent: Number(welfare.percent), max: Number(welfare.max), employer_times: Number(welfare.employer_times) } : null,
  };
  const started: Settings = { pf: now.pf, esi: now.esi, pt: now.pt.map((r) => ({ from: r.from, monthly: r.monthly, february: r.february ?? null })), welfare: w ? { percent: w.percent, max: w.max, employer_times: w.employer_times } : null };
  const unsaved = JSON.stringify(body) !== JSON.stringify(started);
  const m = useMutation({
    mutationFn: () => get(school.PUT("/api/v1/payroll/settings", { body })),
    onSuccess: () => { toast.success(t("app.saved")); return reload(); },
  });
  const add = () => {
    setRows([...rows, { id: nextId, from: rows.length ? "" : "0", monthly: "", february: "" }]);
    setNextId(nextId + 1);
  };
  const change = (id: number, field: Partial<PtDraft>) => setRows(rows.map((r) => (r.id === id ? { ...r, ...field } : r)));
  const yesNo = (on: boolean): YesNo => (on ? "YES" : "NO");
  const answers: [YesNo, string][] = [["YES", t("app.yes")], ["NO", t("app.no")]];
  const part = "grid min-w-0 gap-3 rounded-xl border p-4 md:p-5";
  return (
    <form className="grid min-w-0 gap-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      {!can && !off && <Note>{t("payrollPanel.onlyApprover", { right: t("rights.APPROVE_PAYROLL.name") })}</Note>}
      <section className={part}>
        <Choices label={t("payrollPanel.pf")} value={yesNo(pf)} options={answers} disabled={!can} onChange={(x) => setPf(x === "YES")} />
        <p className="max-w-prose text-sm text-muted-foreground">{t("payrollPanel.pfHelp")}</p>
      </section>
      <section className={part}>
        <Choices label={t("payrollPanel.esi")} value={yesNo(esi)} options={answers} disabled={!can} onChange={(x) => setEsi(x === "YES")} />
        <p className="max-w-prose text-sm text-muted-foreground">{t("payrollPanel.esiHelp")}</p>
      </section>
      <fieldset className={part} disabled={!can}>
        <legend className="sr-only">{t("pay.cut.PROFESSIONAL_TAX")}</legend>
        <div>
          <h2 className="font-semibold" aria-hidden>{t("pay.cut.PROFESSIONAL_TAX")}</h2>
          <p className="max-w-prose text-sm text-muted-foreground">{t("payrollPanel.ptHelp")}</p>
        </div>
        {rows.map((r) => (
          <div key={r.id} className="grid items-end gap-3 border-t pt-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
            <AmountField zero label={t("payrollPanel.ptFrom")} value={r.from} onChange={(e) => change(r.id, { from: e.target.value })} required />
            <AmountField zero label={t("payrollPanel.ptMonthly")} value={r.monthly} onChange={(e) => change(r.id, { monthly: e.target.value })} required />
            <AmountField zero label={t("payrollPanel.ptFebruary")} value={r.february} onChange={(e) => change(r.id, { february: e.target.value })} />
            {can && <Button type="button" variant="outline" className="h-11 justify-self-start" onClick={() => setRows(rows.filter((x) => x.id !== r.id))}><Trash2 aria-hidden /> {t("payrollPanel.remove")}</Button>}
          </div>
        ))}
        {!rows.length && <p className="font-semibold">{t("payrollPanel.ptNone")}</p>}
        {can && rows.length < PT_ROWS_MAX && <Button type="button" variant="outline" className="h-11 justify-self-start" onClick={add}><Plus aria-hidden /> {t("payrollPanel.ptAdd")}</Button>}
      </fieldset>
      <section className={part}>
        <Choices label={t("payrollPanel.welfare")} value={yesNo(fund)} options={answers} disabled={!can} onChange={(x) => setFund(x === "YES")} />
        <p className="max-w-prose text-sm text-muted-foreground">{t("payrollPanel.welfareHelp")}</p>
        {fund && (
          <fieldset disabled={!can} className="grid min-w-0 gap-3 sm:grid-cols-3">
            <AmountField zero label={t("payrollPanel.welfarePercent")} max={100} value={welfare.percent} onChange={(e) => setWelfare({ ...welfare, percent: e.target.value })} required />
            <AmountField zero label={t("payrollPanel.welfareMax")} value={welfare.max} onChange={(e) => setWelfare({ ...welfare, max: e.target.value })} required />
            <AmountField zero label={t("payrollPanel.welfareTimes")} max={100} value={welfare.employer_times} onChange={(e) => setWelfare({ ...welfare, employer_times: e.target.value })} required />
          </fieldset>
        )}
      </section>
      <FormError error={m.error} />
      {can && (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" size="lg" disabled={!unsaved || m.isPending}>{m.isPending ? t("app.loading") : t("app.save")}</Button>
          <p className="min-w-0 flex-1 basis-60 text-sm text-muted-foreground">{t("payrollPanel.settingsFrom")}</p>
        </div>
      )}
      <AskLeave unsaved={unsaved && !m.isPending} />
    </form>
  );
}

/** Which rates of the law this month is worked out with, and where they are written. The platform owner keeps them. */
function RatesInUse() {
  const { t } = useTranslation();
  const month = today().slice(0, 7);
  const q = useQuery({ queryKey: ["admin", "payroll", "run", month], queryFn: () => loadRun(month) });
  return (
    <section className="grid min-w-0 gap-2">
      <h2 className="text-xl font-bold">{t("payrollPanel.rates")}</h2>
      <p className="max-w-prose text-muted-foreground">{t("payrollPanel.ratesText")}</p>
      <Load q={q}>
        {(d) => (
          <>
            {d.notes.includes("TAX_RATES_NOT_RENEWED") && <Note>{t("payrollPanel.look.oldTax")}</Note>}
            <ul className="divide-y rounded-xl border">
              {d.rules.map((r) => (
                <li key={r.kind} className="grid min-w-0 gap-3 px-4 py-4 md:px-5">
                  <div className="min-w-0"><h3 className="font-semibold break-words">{t(`pay.rule.${r.kind}`)}</h3><p className="text-sm text-muted-foreground">{t("payrollPanel.ratesFrom", { month: monthText(r.from_month) })}</p></div>
                  <InWords of={r} />
                  <p className="min-w-0 text-sm break-words text-muted-foreground">{t("payrollPanel.source", { source: r.source })}</p>
                </li>
              ))}
            </ul>
          </>
        )}
      </Load>
    </section>
  );
}
