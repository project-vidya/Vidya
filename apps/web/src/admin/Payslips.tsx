import { dayText, monthText, rupees } from "@vidya/shared";
import { useQuery } from "@tanstack/react-query";
import { Printer } from "lucide-react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useParams, useSearchParams } from "react-router";
import { get, school, type Schema } from "@/api";
import { Heading } from "@/common/DataTable";
import { Note } from "@/common/modules";
import { Empty, Load, Spinner } from "@/common/states";
import { Button } from "@/components/ui/button";
import { localName, number } from "@/i18n";
import { Box } from "./Attendance";
import { BackTo, Line } from "./PayParts";
import { useMe } from "./session";

type Slip = Schema["Slip"];
type Run = Schema["RunView"];

export const loadRun = (run: string) => get(school.GET("/api/v1/payroll/{run}", { params: { path: { run } } }));
export const loadPerson = (run: string, user_id: number) => get(school.GET("/api/v1/payroll/{run}/people/{user_id}", { params: { path: { run, user_id } } }));
export const loadPay = (user_id: number) => get(school.GET("/api/v1/staff/{user_id}/pay", { params: { path: { user_id } } }));

/** The name of a cut. What was typed in has one of its own. */
export function useCutName() {
  const { t } = useTranslation();
  return (x: Pick<Schema["CutLine"], "kind" | "name">) => x.name || t(`pay.cut.${x.kind}`);
}

const OWN_PART = ["pf", "pension", "insurance", "admin", "esi", "welfare"] as const satisfies readonly (keyof Schema["EmployerShare"])[];
/** What the school pays on top, without what is nothing */
export function useOnTop() {
  const { t } = useTranslation();
  return (e: Schema["EmployerShare"]) => OWN_PART.filter((k) => e[k] > 0).map((k) => ({ key: k, name: t(`pay.employer.${k}`), amount: e[k] }));
}

// ── On the screen: every line, and where it comes from ──────────────────────

/** `rules`: the rates that this run was worked out with. */
export function SlipView({ slip: s, unmarked, rules }: { slip: Slip; unmarked: number; rules: Run["rules"] }) {
  const { t } = useTranslation();
  const cutName = useCutName();
  const onTop = useOnTop()(s.employer);
  const since = (kind: Schema["RuleKind"]) => {
    const rule = rules.find((r) => r.kind === kind);
    return rule ? t("payrollPanel.ratesFrom", { month: monthText(rule.from_month) }) : "";
  };
  const days = { paid: number(s.days.paid), all: number(s.days.in_month) };
  const isPart = (kind: Schema["EarnedKind"]) => ["BASIC", "DA", "HRA", "CONVEYANCE", "OTHER"].includes(kind);
  const from: Record<Schema["CutKind"], string> = {
    PF: `${t("payrollPanel.from.wages", { wages: rupees(s.wages) })} ${since("PF")}`,
    ESI: `${t("payrollPanel.from.wages", { wages: rupees(s.wages) })} ${since("ESI")}`,
    PROFESSIONAL_TAX: t("payrollPanel.from.settings", { gross: rupees(s.gross) }),
    WELFARE: t("payrollPanel.from.settings", { gross: rupees(s.gross) }),
    INCOME_TAX: `${t("payrollPanel.from.tax")} ${since("TAX")}`,
    OTHER_CUT: t("payrollPanel.from.typed"),
    NOTICE_CUT: t("payrollPanel.from.typed"),
    ADVANCE: t("payrollPanel.from.advance"),
  };
  return (
    <div className="grid min-w-0 gap-5">
      <section>
        <h3 className="font-bold">{t("pay.days")}</h3>
        <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
          {([["in_month", s.days.in_month], ["employed", s.days.employed], ["unpaid", s.days.unpaid], ["paid", s.days.paid]] as const).map(([k, n]) => (
            <div key={k} className="min-w-0"><dt className="text-sm text-muted-foreground">{t(`pay.day.${k}`)}</dt><dd className="text-lg font-bold tabular-nums">{number(n)}</dd></div>
          ))}
        </dl>
        {unmarked > 0 && <div className="mt-2"><Note>{t("payrollPanel.unmarkedN", { n: number(unmarked) })}</Note></div>}
      </section>
      <section>
        <h3 className="font-bold">{t("pay.earned")}</h3>
        <ul className="divide-y">
          {s.earned.map((x, i) => (
            <Line
              key={i} name={x.name} amount={x.amount}
              from={!isPart(x.kind) ? t("payrollPanel.from.typed") : s.days.paid < s.days.in_month ? t("payrollPanel.from.days", { full: rupees(x.full), ...days }) : t("payrollPanel.from.full")}
            />
          ))}
          <Line strong name={t("pay.gross")} amount={s.gross} />
        </ul>
      </section>
      <section>
        <h3 className="font-bold">{t("pay.cuts")}</h3>
        {s.cuts.length ? (
          <ul className="divide-y">
            {s.cuts.map((x, i) => <Line key={i} minus name={cutName(x)} from={from[x.kind]} amount={x.amount} />)}
            <Line strong minus name={t("pay.cutsTotal")} amount={s.cuts_total} />
          </ul>
        ) : <p className="py-2">{t("pay.noCuts")}</p>}
      </section>
      <p className="flex flex-wrap items-baseline justify-between gap-x-4 rounded-xl bg-black p-4 text-white">
        <span className="font-semibold">{t("pay.net")}</span><b className="text-2xl tabular-nums">{rupees(s.net)}</b>
      </p>
      {s.warnings.length > 0 && <div className="grid gap-2">{s.warnings.map((w) => <Note key={w.kind}>{t(`payrollPanel.warning.${w.kind}`, { amount: "amount" in w ? rupees(w.amount) : "" })}</Note>)}</div>}
      {onTop.length > 0 && (
        <section>
          <h3 className="font-bold">{t("pay.onTop")}</h3>
          <p className="text-sm text-muted-foreground">{t("pay.onTopText")}</p>
          <ul className="divide-y">{onTop.map((x) => <Line key={x.key} name={x.name} amount={x.amount} />)}</ul>
        </section>
      )}
    </div>
  );
}

// ── On paper ────────────────────────────────────────────────────────────────

type Sheet = { row: Schema["RunRow"]; person: Schema["RunPerson"]; details: Schema["PayDetails"] };
/** So many people are asked for at the same time */
const AT_ONCE = 4;

/** All payslips of a run, or with `person` the one of a user. */
async function loadSheets(run: string, person: number, signal: AbortSignal): Promise<{ run: Run; sheets: Sheet[] }> {
  const d = await loadRun(run);
  const rows = d.status === "APPROVED" ? d.rows.filter((r) => !person || r.user_id === person) : [];
  const sheets: Sheet[] = [];
  for (let i = 0; i < rows.length; i += AT_ONCE) {
    signal.throwIfAborted();
    sheets.push(...await Promise.all(rows.slice(i, i + AT_ONCE).map(async (row) => {
      const [slip, pay] = await Promise.all([loadPerson(run, row.user_id), loadPay(row.user_id)]);
      return { row, person: slip, details: pay.details };
    })));
  }
  return { run: d, sheets };
}

/** What comes out of the printer, first on the screen. Only what is approved is a payslip. */
export function PrintPage() {
  const { t } = useTranslation();
  const { run = "" } = useParams();
  const [params] = useSearchParams();
  const person = Number(params.get("person")) || 0;
  const q = useQuery({ queryKey: ["admin", "payroll", "sheets", run, person], queryFn: ({ signal }) => loadSheets(run, person, signal) });
  const back = <BackTo to={`/admin/payroll/${run}`}>{t("app.back")}</BackTo>;
  if (q.isPending) return <>{back}<Spinner text={t(person ? "app.loading" : "payrollPanel.loadingSheets")} /></>;
  return (
    <>
      {back}
      <Load q={q}>
        {(d) => {
          const sheets = d.sheets.map((x, i) => <Paper key={x.row.user_id} run={d.run} sheet={x} last={i === d.sheets.length - 1} />);
          if (!sheets.length) return <Box><Empty title={t("payrollPanel.nothingToPrint")} text={t("payrollPanel.nothingToPrintText")} /></Box>;
          return (
            <>
              <Heading title={t(sheets.length > 1 ? "payrollPanel.payslips" : "pay.slip")} text={t("payrollPanel.sheets", { n: number(sheets.length) })}>
                <Button size="lg" onClick={() => window.print()}><Printer aria-hidden /> {t("app.print")}</Button>
              </Heading>
              <div className="grid min-w-0 justify-items-center gap-6">
                {sheets.map((x) => <div key={x.key} className="w-full max-w-[210mm] min-w-0 overflow-x-auto rounded-xl border p-4 sm:p-[12mm]"><div className="min-w-[32rem]">{x}</div></div>)}
              </div>
              {/* The same sheets once more, outside of the page: `data-print` in index.css hides everything else when printing */}
              {createPortal(<div data-print="page" className="hidden bg-white text-black print:block">{sheets}</div>, document.body)}
            </>
          );
        }}
      </Load>
    </>
  );
}

/** One payslip on one sheet of A4. */
function Paper({ run, sheet: { row, person, details }, last }: { run: Run; sheet: Sheet; last: boolean }) {
  const { t } = useTranslation();
  const me = useMe();
  const cutName = useCutName();
  const onTop = useOnTop()(person.slip.employer);
  const { slip: s } = person;
  const about: [string, ReactNode][] = [
    [t("people.name"), <b key="name">{person.name}</b>],
    [t("people.staffId"), person.login_id],
    [t("people.job"), person.job_title],
    [t("people.joined"), row.joined_on && dayText(row.joined_on)],
    [t("people.lastDay"), run.kind === "FINAL" && row.left_on && dayText(row.left_on)],
    [t("pay.uan"), details.uan],
    [t("pay.esiNo"), details.esi_no],
  ];
  const days = ([["in_month", s.days.in_month], ["employed", s.days.employed], ["unpaid", s.days.unpaid], ["paid", s.days.paid]] as const)
    .map(([k, n]) => `${t(`pay.day.${k}`)}: ${number(n)}`);
  /** Both sums stand on one line, however many lines are above them */
  const list = (title: string, lines: [string, number][], sum: string, total: number) => {
    const line = "flex items-baseline justify-between gap-[3mm] py-[1.2mm]";
    const both = (name: string, amount: number) => <><span className="min-w-0 break-words">{name}</span><span className="shrink-0 tabular-nums">{rupees(amount)}</span></>;
    return (
      <section className="flex min-w-0 flex-col">
        <h3 className="border-b-2 border-black pb-[1.5mm] font-bold">{title}</h3>
        <ul className="py-[1mm]">{lines.map(([name, amount], i) => <li key={i} className={line}>{both(name, amount)}</li>)}</ul>
        <p className={`${line} mt-auto border-t border-black font-bold`}>{both(sum, total)}</p>
      </section>
    );
  };
  return (
    <article className={`grid gap-[6mm] text-[10.5pt] leading-snug ${last ? "" : "print:break-after-page"}`}>
      <header className="border-b-2 border-black pb-[3mm]">
        <p className="text-[15pt] font-bold break-words">{localName(me.school)}</p>
        <h2 className="text-[12pt]">{t(run.kind === "FINAL" ? "pay.finalFor" : "pay.slipFor", { month: monthText(run.month) })}</h2>
      </header>
      <dl className="grid grid-cols-2 gap-x-[8mm] gap-y-[1.5mm]">
        {about.filter(([, v]) => v).map(([name, v]) => <div key={name} className="flex min-w-0 gap-[2mm]"><dt className="shrink-0">{name}:</dt><dd className="min-w-0 break-words tabular-nums">{v}</dd></div>)}
      </dl>
      <p className="border-y border-black py-[2mm]">{days.join(", ")}</p>
      <div className="grid grid-cols-2 gap-x-[10mm]">
        {list(t("pay.earned"), s.earned.map((x) => [x.name, x.amount]), t("pay.gross"), s.gross)}
        {list(t("pay.cuts"), s.cuts.map((x) => [cutName(x), x.amount]), t("pay.cutsTotal"), s.cuts_total)}
      </div>
      <p className="flex items-baseline justify-between gap-[5mm] border-2 border-black px-[4mm] py-[3mm] text-[13pt] font-bold"><span>{t("pay.net")}</span><span className="whitespace-nowrap tabular-nums">{rupees(s.net)}</span></p>
      <p>{person.paid_on ? t("pay.paidOn", { day: dayText(person.paid_on), how: t(`pay.how.${person.paid_how ?? "BANK"}`) }) : t("pay.notPaidYet")}</p>
      {onTop.length > 0 && <p className="text-[9pt]">{t("pay.onTop")}: {onTop.map((x) => `${x.name} ${rupees(x.amount)}`).join(", ")}</p>}
      <footer className="border-t border-black pt-[2mm] text-[8.5pt]">{t("payrollPanel.withVidya")}</footer>
    </article>
  );
}
