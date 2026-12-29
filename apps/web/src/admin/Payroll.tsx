import { dayText, monthText, rupees, runStage } from "@vidya/shared";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, CircleAlert, Settings } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, Route, Routes } from "react-router";
import { get, school, type Schema } from "@/api";
import { Heading } from "@/common/DataTable";
import { Note } from "@/common/modules";
import { Empty, Load, Problem, Spinner } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { number } from "@/i18n";
import { Box } from "./Attendance";
import { LeftOutList } from "./PayParts";
import { RunPage } from "./PayrollRun";
import { PayrollSettingsPage, useSettings } from "./PayrollSettings";
import { loadRun, PrintPage } from "./Payslips";
import { PersonPayPage } from "./PersonPay";
import { orNothing, useMe, uses } from "./session";

/** Everything of payroll: the months, one of them, the settings, and the pay of one person */
export function PayrollPages() {
  const { t } = useTranslation();
  const off = !uses(useMe(), "PAYROLL");
  return (
    <>
      {off && <p className="rounded-xl bg-black p-5 text-white">{t("moduleOff.look")}</p>}
      <Routes>
        <Route index element={<Months off={off} />} />
        <Route path="settings" element={<PayrollSettingsPage off={off} />} />
        <Route path="people/:id" element={<PersonPayPage off={off} />} />
        <Route path=":run" element={<RunPage off={off} />} />
        <Route path=":run/print" element={<PrintPage />} />
        <Route path="*" element={<Navigate to="/admin/payroll" replace />} />
      </Routes>
    </>
  );
}

function Months({ off }: { off: boolean }) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ["admin", "payroll", "months", off],
    queryFn: () => get(school.GET("/api/v1/payroll")).catch(orNothing<Schema["PayrollOverview"] | null>(off, null)),
  });
  return (
    <>
      <Heading title={t("nav.payroll")} text={t("payrollPanel.text")}>
        <Link to="/admin/payroll/settings" className={buttonVariants({ variant: "outline", className: "h-11" })}><Settings aria-hidden /> {t("payrollPanel.settings")}</Link>
      </Heading>
      <Load q={q}>
        {(d) => {
          if (!d || (!d.months.length && !d.finals.length && !d.left_out.length)) return <Box><Empty title={t("payrollPanel.nothing")} /></Box>;
          const begins = !off && d.months.length > 0 && d.months.every((m) => m.status === "OPEN");
          return (
            <>
              {begins && <FirstTime month={d.months[0]!.month} />}
              {d.left_out.length > 0 && (
                <section className="flex min-w-0 items-start gap-3 rounded-xl border p-4 md:p-5">
                  <CircleAlert className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
                  <div className="grid min-w-0 flex-1 gap-1.5">
                    <h2 className="font-bold">{t("payrollPanel.look.leftOut", { n: number(d.left_out.length) })}</h2>
                    <p className="max-w-prose text-muted-foreground">{t("payrollPanel.look.leftOutText")}</p>
                    <LeftOutList of={d.left_out} />
                  </div>
                </section>
              )}
              {d.finals.length > 0 && (
                <section className="grid min-w-0 gap-2">
                  <h2 className="text-xl font-bold">{t("payrollPanel.finals")}</h2>
                  <ul className="divide-y rounded-xl border">
                    {d.finals.map((f) => (
                      <Entry
                        key={f.run} to={f.run} title={f.name} text={`${f.login_id}, ${t("people.lastDayOn", { day: dayText(f.left_on) })}`}
                        state={<Badge variant={f.status === "OPEN" ? "outline" : "default"} className="h-7 px-3 text-sm">{t(f.status === "APPROVED" ? "payrollPanel.toPay" : `payrollPanel.stage.${f.status}`)}</Badge>}
                      />
                    ))}
                  </ul>
                </section>
              )}
              {d.months.length > 0 && (
                <section className="grid min-w-0 gap-2">
                  <h2 className="text-xl font-bold">{t("payrollPanel.months")}</h2>
                  {begins && <Note>{t("payrollPanel.firstMonth")}</Note>}
                  <ul className="divide-y rounded-xl border">{d.months.map((m) => <Entry key={m.month} to={m.month} title={monthText(m.month)} net={m.net} state={<Stage month={m} />} />)}</ul>
                </section>
              )}
            </>
          );
        }}
      </Load>
    </>
  );
}

function Stage({ month: m }: { month: Schema["MonthLine"] }) {
  const { t } = useTranslation();
  const stage = runStage(m);
  const word = stage === "APPROVED" && m.paid ? t("payrollPanel.paidOf", { n: number(m.paid), all: number(m.people ?? 0) }) : t(`payrollPanel.stage.${stage}`);
  return <Badge variant={stage === "PAID" ? "success" : stage === "OPEN" ? "outline" : "default"} className="h-auto min-h-7 px-3 py-1 text-sm whitespace-normal">{word}</Badge>;
}

/** The whole line leads to the page of a month or of a settlement. */
function Entry({ to, title, text, net, state }: { to: string; title: string; text?: string; net?: number | null; state: ReactNode }) {
  const { t } = useTranslation();
  return (
    <li>
      <Link to={`/admin/payroll/${to}`} className="group flex min-h-16 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 md:px-5">
        <span className="min-w-0 flex-1 basis-44 break-words"><span className="block text-lg font-bold group-hover:text-primary">{title}</span>{text && <span className="block text-muted-foreground tabular-nums">{text}</span>}</span>
        {state}
        {net != null && <span className="text-right sm:w-36"><span className="block text-lg font-bold tabular-nums">{rupees(net)}</span><span className="block text-sm text-muted-foreground">{t("payrollPanel.netTotal")}</span></span>}
        <ChevronRight className="size-5 shrink-0 text-muted-foreground" aria-hidden />
      </Link>
    </li>
  );
}

/** Before the first month is checked: what to do, in order. */
function FirstTime({ month }: { month: string }) {
  const { t } = useTranslation();
  const settings = useSettings();
  const run = useQuery({ queryKey: ["admin", "payroll", "run", month], queryFn: () => loadRun(month) });
  const s = settings.data;
  const without = run.data?.without_salary ?? [];
  const word = (on: boolean) => t(on ? "app.yes" : "app.no");
  const steps: [title: string, inside: ReactNode][] = [
    [t("payrollPanel.first.settings"), (
      <>
        <p className="text-muted-foreground">{t("payrollPanel.first.settingsText")}</p>
        {s && <p className="font-semibold">{t("payrollPanel.first.now", { pf: word(s.pf), esi: word(s.esi), pt: word(s.pt.length > 0) })}</p>}
        <Link to="/admin/payroll/settings" className={buttonVariants({ variant: "outline", className: "h-11" })}>{t("payrollPanel.first.toSettings")}</Link>
      </>
    )],
    [t("payrollPanel.first.salaries"), (
      <>
        <p className="text-muted-foreground">{t("payrollPanel.first.salariesText")}</p>
        {run.isPending ? <Spinner /> : !run.data ? <Problem error={run.error} retry={() => void run.refetch()} /> : without.length ? (
          <>
            <p className="font-semibold">{t("payrollPanel.look.noSalary", { n: number(without.length) })}</p>
            <ul className="grid w-full gap-x-6 sm:grid-cols-2 lg:grid-cols-3">
              {without.map((p) => (
                <li key={p.user_id} className="min-w-0">
                  <Link to={`/admin/payroll/people/${p.user_id}`} className="flex min-h-11 items-center gap-2 break-words hover:text-primary">
                    <span className="min-w-0"><span className="font-semibold underline underline-offset-4">{p.name}</span> <span className="text-sm text-muted-foreground">{[p.login_id, p.job_title].filter(Boolean).join(", ")}</span></span>
                  </Link>
                </li>
              ))}
            </ul>
          </>
        ) : <p className="font-semibold">{t("payrollPanel.first.allHave")}</p>}
      </>
    )],
    [t("payrollPanel.first.month"), (
      <>
        <p className="text-muted-foreground">{t("payrollPanel.first.monthText")}</p>
        <Link to={`/admin/payroll/${month}`} className={buttonVariants({ variant: without.length || !run.data ? "outline" : "default", className: "h-auto min-h-11 py-2 whitespace-normal" })}>{t("payrollPanel.first.toMonth", { month: monthText(month) })}</Link>
      </>
    )],
  ];
  return (
    <section className="grid min-w-0 gap-4 rounded-xl border p-4 md:p-6">
      <h2 className="text-xl font-bold">{t("payrollPanel.first.title")}</h2>
      <ol className="grid gap-5">
        {steps.map(([title, inside], i) => (
          <li key={title} className="flex items-start gap-3 md:gap-4">
            <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-black font-bold text-white">{i + 1}</span>
            <div className="grid min-w-0 flex-1 justify-items-start gap-2"><h3 className="pt-1 text-lg leading-tight font-bold">{title}</h3>{inside}</div>
          </li>
        ))}
      </ol>
    </section>
  );
}
