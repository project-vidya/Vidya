import { addMonths, dayText, extraMonths, monthText, nextOpenMonth, rupees } from "@vidya/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, HandCoins, Pencil, Plus, Printer, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { Heading } from "@/common/DataTable";
import { Field, SelectField } from "@/common/fields";
import { Note, today } from "@/common/modules";
import { Empty, FormError, Load } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelectOption } from "@/components/ui/native-select";
import { number } from "@/i18n";
import { cn } from "@/lib/utils";
import { Box } from "./Attendance";
import { AmountField, BackTo, Choices, extraOf, ExtraFields, MonthField, once, usePartsLeft, yearAhead } from "./PayParts";
import { loadPay } from "./Payslips";
import { orNothing, useReload } from "./session";

type Pay = Schema["PersonPay"];
type Advance = Schema["AdvanceRow"];
type Salary = Schema["SalaryRow"];
type PartKind = Schema["PartKind"];

export const usePay = (userId: number, off = false) =>
  useQuery({ queryKey: ["admin", "payroll", "person", userId, off], queryFn: () => loadPay(userId).catch(orNothing<Pay | null>(off, null)) });

/** The salary that holds in a month. They stand newest first. */
export const salaryIn = (d: Pay, month: string): Salary | undefined => d.salaries.find((s) => s.from_month <= month);

/** The salary of one person, and all that belongs to it */
export function PersonPayPage({ off }: { off: boolean }) {
  const { t } = useTranslation();
  const { id } = useParams();
  const q = usePay(Number(id) || 0, off);
  return (
    <>
      <BackTo to="/admin/payroll">{t("payrollPanel.allMonths")}</BackTo>
      <Load q={q}>{(d) => (d ? <OnePerson key={d.user_id} d={d} /> : <Box><Empty title={t("payrollPanel.nothing")} /></Box>)}</Load>
    </>
  );
}

function OnePerson({ d }: { d: Pay }) {
  const { t } = useTranslation();
  const reload = useReload();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [form, setForm] = useState<"salary" | "details" | null>(null);
  const about = [d.login_id, d.job_title, d.joined_on && `${t("people.joined")}: ${dayText(d.joined_on)}`, d.left_on && t("people.lastDayOn", { day: dayText(d.left_on) })];
  /** Whatever came back, the page shows what is there now. */
  const send = (what: Promise<unknown>) => what.finally(() => void reload());
  const parts = { d, setAsk, send };
  return (
    <>
      <Heading title={d.name} text={about.filter(Boolean).join(", ")} />
      {!d.details.paid_here && <p className="rounded-xl bg-black p-5 text-white">{t("payrollPanel.notHere")}</p>}
      <div className="grid min-w-0 items-start gap-5 xl:grid-cols-2">
        <LeftOut {...parts} />
        <Salaries {...parts} onNew={() => setForm("salary")} />
        <Details d={d} onChange={() => setForm("details")} />
        <Extras {...parts} />
        <Advances {...parts} />
        <Slips d={d} />
      </div>
      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)} disablePointerDismissal>
        <DialogContent className="sm:max-w-2xl">
          {form === "salary" && <SalaryForm d={d} onClose={() => setForm(null)} />}
          {form === "details" && <DetailsForm d={d} onClose={() => setForm(null)} />}
        </DialogContent>
      </Dialog>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

type PartProps = { d: Pay; setAsk: (ask: Ask) => void; send: (what: Promise<unknown>) => Promise<unknown> };

function Part({ title, text, button, children }: { title: string; text?: string; button?: ReactNode; children: ReactNode }) {
  return (
    <section className="grid min-w-0 gap-3 rounded-xl border p-4 md:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-56"><h2 className="text-xl font-bold">{title}</h2>{text && <p className="text-muted-foreground">{text}</p>}</div>
        {button}
      </div>
      {children}
    </section>
  );
}
const OUTLINE = { variant: "outline", className: "h-11" } as const;

// ── The salary ──────────────────────────────────────────────────────────────

function Salaries({ d, setAsk, send, onNew }: PartProps & { onNew: () => void }) {
  const { t } = useTranslation();
  const month = today().slice(0, 7);
  const now = salaryIn(d, month);
  const remove = (s: Salary) => setAsk({
    title: t("payrollPanel.salaryRemoveAsk", { month: monthText(s.from_month) }), text: t("payrollPanel.salaryRemoveText"), yes: t("payrollPanel.remove"), danger: true,
    run: () => send(get(school.DELETE("/api/v1/staff/{user_id}/salaries/{id}", { params: { path: { user_id: d.user_id, id: s.id } } }))),
  });
  return (
    <Part title={t("payrollPanel.salary")} button={d.may_change && <Button {...(d.salaries.length ? OUTLINE : { className: "h-11" })} onClick={onNew}><Plus aria-hidden /> {t("payrollPanel.salaryNew")}</Button>}>
      {!d.salaries.length && <p className="font-semibold">{t("payrollPanel.salaryNone")}</p>}
      {d.salaries.map((s) => (
        <div key={s.id} className={cn("grid gap-1 rounded-lg border p-3", s === now && "border-2 border-black")}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold">
              {t("payrollPanel.fromMonth", { month: monthText(s.from_month) })}{" "}
              {s === now ? <Badge className="bg-black">{t("payrollPanel.holds")}</Badge> : s.from_month > month && <Badge variant="outline">{t("payrollPanel.begins")}</Badge>}
            </p>
            <b className="text-lg tabular-nums">{t("payrollPanel.aMonth", { amount: rupees(s.total) })}</b>
          </div>
          <ul>{s.parts.map((p, i) => <li key={i} className="flex justify-between gap-4 py-0.5"><span className="min-w-0 break-words">{p.name}</span><span className="tabular-nums">{rupees(p.monthly)}</span></li>)}</ul>
          {d.may_change && !s.used && <Button {...OUTLINE} className="mt-1 h-11 justify-self-start" onClick={() => remove(s)}><Trash2 aria-hidden /> {t("payrollPanel.remove")}<span className="sr-only">: {monthText(s.from_month)}</span></Button>}
        </div>
      ))}
    </Part>
  );
}

const KINDS = ["BASIC", "DA", "HRA", "CONVEYANCE", "OTHER"] as const satisfies readonly PartKind[];
const PARTS_MAX = 15;
/** `name` is empty while the part is called like its kind */
type Draft = { id: number; kind: PartKind; name: string | null; monthly: string };

/** The next salary starts from the present one, so a raise is only another number. */
function SalaryForm({ d, onClose }: { d: Pay; onClose: () => void }) {
  const { t } = useTranslation();
  const reload = useReload();
  const thisMonth = today().slice(0, 7);
  const first = d.paid_until ? addMonths(d.paid_until, 1) : addMonths(thisMonth, -12);
  const begins = nextOpenMonth(thisMonth, d.paid_until);
  const [from, setFrom] = useState(begins);
  const old = d.salaries[0];
  const [parts, setParts] = useState<Draft[]>(() => old ? old.parts.map((p, id) => ({ id, kind: p.kind, name: p.name, monthly: String(p.monthly) })) : [{ id: 0, kind: "BASIC", name: null, monthly: "" }]);
  const [nextId, setNextId] = useState(parts.length);
  const nameOf = (p: Draft) => p.name ?? t(`pay.part.${p.kind}`);
  const total = parts.reduce((sum, p) => sum + (Number(p.monthly) || 0), 0);
  const change = (id: number, field: Partial<Draft>) => setParts(parts.map((p) => (p.id === id ? { ...p, ...field } : p)));
  const add = () => {
    setParts([...parts, { id: nextId, kind: KINDS.find((k) => k !== "DA" && !parts.some((p) => p.kind === k)) ?? "OTHER", name: null, monthly: "" }]);
    setNextId(nextId + 1);
  };
  const m = useMutation({
    mutationFn: () => get(school.POST("/api/v1/staff/{user_id}/salaries", {
      params: { path: { user_id: d.user_id } }, body: { from_month: from, parts: parts.map((p) => ({ kind: p.kind, name: nameOf(p).trim(), monthly: Number(p.monthly) })) },
    })),
    onSuccess: () => { toast.success(t("app.saved")); onClose(); },
    onSettled: () => void reload(),
  });
  const replaces = d.salaries.some((s) => s.from_month === from);
  return (
    <form className="grid min-w-0 gap-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <DialogHeader>
        <DialogTitle className="pr-8 break-words">{t("payrollPanel.salaryOf", { name: d.name })}</DialogTitle>
        <DialogDescription>{t("payrollPanel.salaryText")}</DialogDescription>
      </DialogHeader>
      <MonthField label={t("payrollPanel.salaryFrom")} first={first} last={yearAhead(begins)} value={from} onChange={(e) => setFrom(e.target.value)} />
      {d.paid_until && <p className="-mt-2 text-sm text-muted-foreground">{t("payrollPanel.paidUntil", { month: monthText(d.paid_until) })}</p>}
      {replaces && <Note>{t("payrollPanel.salaryReplaces")}</Note>}
      <ul className="grid gap-3">
        {parts.map((p) => (
          <li key={p.id} className="grid min-w-0 items-end gap-3 rounded-lg border p-3 sm:grid-cols-[minmax(0,1.1fr)_minmax(0,1.1fr)_minmax(0,1fr)_auto]">
            <SelectField label={t("payrollPanel.what")} value={p.kind} onChange={(e) => change(p.id, { kind: e.target.value as PartKind, name: null })}>
              {KINDS.map((k) => <NativeSelectOption key={k} value={k}>{t(`pay.part.${k}`)}</NativeSelectOption>)}
            </SelectField>
            <Field label={t("payrollPanel.lineName")} value={nameOf(p)} maxLength={40} autoComplete="off" required onChange={(e) => change(p.id, { name: e.target.value })} />
            <AmountField zero label={t("payrollPanel.monthly")} value={p.monthly} required onChange={(e) => change(p.id, { monthly: e.target.value })} />
            <Button type="button" variant="outline" size="icon" className="size-11" disabled={parts.length === 1} aria-label={`${t("payrollPanel.remove")}: ${nameOf(p)}`} onClick={() => setParts(parts.filter((x) => x.id !== p.id))}><Trash2 aria-hidden /></Button>
          </li>
        ))}
      </ul>
      {parts.length < PARTS_MAX && <Button type="button" {...OUTLINE} className="h-11 justify-self-start" onClick={add}><Plus aria-hidden /> {t("payrollPanel.partAdd")}</Button>}
      <p className="text-sm text-muted-foreground">{t("payrollPanel.kindHelp")}</p>
      <p role="status" className="flex items-baseline justify-between gap-4 rounded-lg bg-black px-4 py-3 text-white"><span>{t("payrollPanel.wholeMonth")}</span><b className="text-xl tabular-nums">{rupees(total)}</b></p>
      <FormError error={m.error} />
      <Buttons busy={m.isPending} onClose={onClose} />
    </form>
  );
}

function Buttons({ busy, onClose }: { busy: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <DialogFooter>
      <Button type="button" {...OUTLINE} onClick={onClose}>{t("app.cancel")}</Button>
      <Button type="submit" className="h-11" disabled={busy}>{busy ? t("app.loading") : t("app.save")}</Button>
    </DialogFooter>
  );
}

// ── Details ─────────────────────────────────────────────────────────────────

/** 1234 5678 9012, as people read it out */
const inFours = (no: string) => no.replace(/(\d{4})(?=\d)/g, "$1 ");

function Details({ d: { details: x, may_change }, onChange }: { d: Pay; onChange: () => void }) {
  const { t } = useTranslation();
  const yes = (on: boolean) => t(on ? "app.yes" : "app.no");
  const facts: [string, string][] = [
    [t("payrollPanel.paidHere"), yes(x.paid_here)],
    [t("pay.cut.PF"), [yes(x.pf_member), x.pf_member && x.pf_full_wage && t("payrollPanel.pfFull"), x.pf_member && !x.pf_pension && t("payrollPanel.noPension")].filter(Boolean).join(", ")],
    [t("pay.cut.ESI"), [t(`payrollPanel.esiBy.${x.esi}`), x.esi === "AUTO" && x.esi_kept_until && t("payrollPanel.esiKept", { day: dayText(x.esi_kept_until) })].filter(Boolean).join(", ")],
    [t("pay.cut.INCOME_TAX"), x.tax === "FIXED" ? t("payrollPanel.taxFixed", { amount: rupees(x.tax_fixed ?? 0) }) : t("payrollPanel.taxAuto")],
    [t("pay.uan"), x.uan ? inFours(x.uan) : "–"],
    [t("pay.esiNo"), x.esi_no ?? "–"],
  ];
  const { before } = x;
  if (before) facts.push([t("payrollPanel.before"), before.taxable || before.tax ? t("payrollPanel.beforeSaid", { from: dayText(before.year), taxable: rupees(before.taxable), tax: rupees(before.tax) }) : t("payrollPanel.beforeNothing", { from: dayText(before.year) })]);
  return (
    <Part title={t("payrollPanel.details")} button={may_change && <Button {...OUTLINE} onClick={onChange}><Pencil aria-hidden /> {t("app.change")}</Button>}>
      <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
        {facts.map(([name, value]) => <div key={name} className="min-w-0"><dt className="text-sm text-muted-foreground">{name}</dt><dd className="font-semibold break-words tabular-nums">{value}</dd></div>)}
      </dl>
    </Part>
  );
}

function DetailsForm({ d, onClose }: { d: Pay; onClose: () => void }) {
  const { t } = useTranslation();
  const reload = useReload();
  const [x, setX] = useState(d.details);
  const set = (field: Partial<typeof x>) => setX({ ...x, ...field });
  const [fixed, setFixed] = useState(x.tax_fixed == null ? "" : String(x.tax_fixed));
  const year = d.tax_year;
  // What was earned in an earlier tax year counts no more
  const kept = x.before?.year === year ? x.before : undefined;
  const [before, setBefore] = useState({
    said: (!kept ? "UNKNOWN" : kept.taxable || kept.tax ? "SOME" : "NOTHING") as "UNKNOWN" | "NOTHING" | "SOME",
    taxable: String(kept?.taxable || ""), tax: String(kept?.tax ?? ""),
  });
  /** Nothing is an answer too. Without any the page of the month asks. */
  const earned = () => {
    if (before.said === "NOTHING") return { year, taxable: 0, tax: 0 };
    if (before.said === "SOME") return { year, taxable: Number(before.taxable), tax: Number(before.tax) };
    return kept ? null : x.before;
  };
  const m = useMutation({
    mutationFn: () => get(school.PUT("/api/v1/staff/{user_id}/pay-details", {
      params: { path: { user_id: d.user_id } },
      body: {
        ...x, uan: x.uan?.trim() || null, esi_no: x.esi_no?.trim() || null, esi_kept_until: x.esi_kept_until || null,
        tax_fixed: x.tax === "FIXED" ? Number(fixed) : null,
        before: earned(),
      },
    })),
    onSuccess: () => { toast.success(t("app.saved")); onClose(); },
    onSettled: () => void reload(),
  });
  const tick = (name: string, checked: boolean, onChange: (on: boolean) => void, help?: string) => (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2">
      <Checkbox className="mt-0.5" checked={checked} onCheckedChange={onChange} />
      <span className="min-w-0 flex-1 font-medium">{name}{help && <span className="block text-sm font-normal text-muted-foreground">{help}</span>}</span>
    </label>
  );
  const group = "grid min-w-0 gap-2 rounded-lg border p-3";
  return (
    <form className="grid min-w-0 gap-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <DialogHeader>
        <DialogTitle className="pr-8 break-words">{t("payrollPanel.detailsOf", { name: d.name })}</DialogTitle>
        <DialogDescription>{t("payrollPanel.detailsText")}</DialogDescription>
      </DialogHeader>
      {tick(t("payrollPanel.paidHere"), x.paid_here, (paid_here) => set({ paid_here }), t("payrollPanel.paidHereHelp"))}
      <div className={group}>
        {tick(t("payrollPanel.pfMember"), x.pf_member, (pf_member) => set({ pf_member }))}
        {x.pf_member && (
          <>
            {tick(t("payrollPanel.pfPension"), x.pf_pension, (pf_pension) => set({ pf_pension }), t("payrollPanel.pfPensionHelp"))}
            {tick(t("payrollPanel.pfFull"), x.pf_full_wage, (pf_full_wage) => set({ pf_full_wage }), t("payrollPanel.pfFullHelp"))}
          </>
        )}
        <Field label={t("pay.uan")} help={t("payrollPanel.uanHelp")} inputMode="numeric" autoComplete="off" maxLength={20} value={x.uan ?? ""} onChange={(e) => set({ uan: e.target.value })} />
      </div>
      <div className={group}>
        <Choices label={t("pay.cut.ESI")} value={x.esi} options={[["AUTO", t("payrollPanel.esiBy.AUTO")], ["NEVER", t("payrollPanel.esiBy.NEVER")]]} onChange={(esi) => set({ esi })} />
        {x.esi === "AUTO" && <Field label={t("payrollPanel.esiKeptUntil")} help={t("payrollPanel.esiKeptHelp")} type="date" value={x.esi_kept_until ?? ""} onChange={(e) => set({ esi_kept_until: e.target.value })} />}
        <Field label={t("pay.esiNo")} help={t("payrollPanel.esiNoHelp")} inputMode="numeric" autoComplete="off" maxLength={20} value={x.esi_no ?? ""} onChange={(e) => set({ esi_no: e.target.value })} />
      </div>
      <div className={group}>
        <Choices label={t("pay.cut.INCOME_TAX")} value={x.tax} options={[["AUTO", t("payrollPanel.taxAuto")], ["FIXED", t("payrollPanel.taxFixedChoice")]]} onChange={(tax) => set({ tax })} />
        {x.tax === "FIXED" ? <AmountField zero label={t("payrollPanel.taxEach")} value={fixed} onChange={(e) => setFixed(e.target.value)} required />
          : <p className="text-sm text-muted-foreground">{t("payrollPanel.taxHelp")}</p>}
      </div>
      <div className={group}>
        <Choices
          label={t("payrollPanel.beforeAsk", { from: dayText(year) })} value={before.said} onChange={(said) => setBefore({ ...before, said })}
          options={(["UNKNOWN", "NOTHING", "SOME"] as const).map((k) => [k, t(`payrollPanel.beforeBy.${k}`)])}
        />
        <p className="text-sm text-muted-foreground">{t("payrollPanel.beforeHelp")}</p>
        {before.said === "SOME" && (
          <div className="grid gap-3 sm:grid-cols-2">
            <AmountField zero label={t("payrollPanel.beforeTaxable")} value={before.taxable} onChange={(e) => setBefore({ ...before, taxable: e.target.value })} required />
            <AmountField zero label={t("payrollPanel.beforeTax")} value={before.tax} onChange={(e) => setBefore({ ...before, tax: e.target.value })} required />
          </div>
        )}
      </div>
      <FormError error={m.error} />
      <Buttons busy={m.isPending} onClose={onClose} />
    </form>
  );
}

// ── Days that no payslip has ────────────────────────────────────────────────

/** The office pays them with a later month or in another way, and then says so. */
function LeftOut(props: PartProps) {
  const { d, setAsk, send } = props;
  const { t } = useTranslation();
  const add = useAddExtra(props);
  if (!d.left_out.length && !d.by_hand.length) return null;
  const settle = (x: Schema["LeftOut"]) => setAsk({
    title: t("payrollPanel.days.settledAsk"), text: t("payrollPanel.days.settledText", { name: d.name, month: monthText(x.month), n: number(x.days) }),
    fields: <Field label={t("payrollPanel.days.how")} help={t("payrollPanel.days.howHelp")} name="note" maxLength={NOTE_MAX} autoComplete="off" required />,
    yes: t("payrollPanel.days.settled"),
    run: (f) => send(get(school.POST("/api/v1/staff/{user_id}/by-hand", {
      params: { path: { user_id: d.user_id } }, body: { month: x.month, days: x.days, note: (f.get("note") as string).trim() },
    }))),
  });
  const takeBack = (x: Schema["ByHand"]) => setAsk({
    title: t("payrollPanel.days.removeAsk"), text: `${monthText(x.month)}. ${t("payrollPanel.days.removeText")}`, yes: t("payrollPanel.remove"), danger: true,
    run: () => send(get(school.DELETE("/api/v1/staff/{user_id}/by-hand/{month}", { params: { path: { user_id: d.user_id, month: x.month } } }))),
  });
  return (
    <Part title={t("payrollPanel.days.title")} text={d.left_out.length ? t("payrollPanel.days.text") : undefined}>
      <ul className="divide-y">
        {d.left_out.map((x) => (
          <li key={x.month} className="grid gap-2 py-2.5">
            <b className="font-semibold tabular-nums">{t("payrollPanel.leftOutMonth", { month: monthText(x.month), n: number(x.days) })}</b>
            {d.may_change && (
              <div className="flex flex-wrap gap-2">
                {add && <Button {...OUTLINE} onClick={() => add({ kind: "ARREARS", name: t("payrollPanel.days.lineName", { month: monthText(x.month) }) })}><Plus aria-hidden /> {t("payrollPanel.days.enter")}</Button>}
                <Button {...OUTLINE} onClick={() => settle(x)}><Check aria-hidden /> {t("payrollPanel.days.settled")}</Button>
              </div>
            )}
          </li>
        ))}
        {d.by_hand.map((x) => (
          <li key={`settled ${x.month}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
            <span className="min-w-0 flex-1 basis-40 break-words tabular-nums">{t("payrollPanel.days.settledSaid", { month: monthText(x.month), n: number(x.days) })}<span className="block text-sm text-muted-foreground">{x.note}</span></span>
            {d.may_change && <Button {...OUTLINE} onClick={() => takeBack(x)}><Trash2 aria-hidden /> {t("payrollPanel.remove")}<span className="sr-only">: {monthText(x.month)}</span></Button>}
          </li>
        ))}
      </ul>
    </Part>
  );
}

// ── For one month only ──────────────────────────────────────────────────────

/** Asks for a bonus, a cut or something else for one month. `first`: with what the form begins. Nothing when no month is open for this person. */
function useAddExtra({ d, setAsk, send }: PartProps) {
  const { t } = useTranslation();
  if (!d.may_change || !d.open_from) return undefined;
  const { first: from, month, last } = extraMonths(today().slice(0, 7), d.open_from, d.left_on);
  return (first?: { kind: Schema["ExtraKind"]; name: string }) => setAsk({
    title: t("payrollPanel.extraAsk"), text: d.name,
    fields: (
      <>
        <MonthField label={t("payrollPanel.inMonth")} name="month" first={from} last={last} defaultValue={month} />
        <ExtraFields first={first?.kind} name={first?.name} />
        <AmountField label={t("payrollPanel.amount")} name="amount" required />
      </>
    ),
    run: (f) => send(once(get(school.POST("/api/v1/staff/{user_id}/extras", {
      params: { path: { user_id: d.user_id } }, body: { month: f.get("month") as string, ...extraOf(f), amount: Number(f.get("amount")) },
    })))),
  });
}

function Extras(props: PartProps) {
  const { d, setAsk, send } = props;
  const { t } = useTranslation();
  const add = useAddExtra(props);
  const remove = (x: Schema["ExtraRow"]) => setAsk({
    title: t("payrollPanel.removeAsk", { name: x.name }), text: `${monthText(x.month)}, ${rupees(x.amount)}`, yes: t("payrollPanel.remove"), danger: true,
    run: () => send(get(school.DELETE("/api/v1/payroll/extras/{id}", { params: { path: { id: x.id } } }))),
  });
  return (
    <Part title={t("payrollPanel.extras")} text={t("payrollPanel.extrasText")} button={add && <Button {...OUTLINE} onClick={() => add()}><Plus aria-hidden /> {t("payrollPanel.extra")}</Button>}>
      {d.extras.length ? (
        <ul className="divide-y">
          {d.extras.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
              <span className="min-w-0 flex-1 basis-40 break-words"><b className="font-semibold">{x.name}</b><span className="block text-sm text-muted-foreground">{monthText(x.month)}</span></span>
              <b className="tabular-nums">{x.kind === "OTHER_CUT" || x.kind === "NOTICE_CUT" ? `−${rupees(x.amount)}` : rupees(x.amount)}</b>
              {d.may_change && <Button {...OUTLINE} onClick={() => remove(x)}><Trash2 aria-hidden /> {t("payrollPanel.remove")}<span className="sr-only">: {x.name}</span></Button>}
            </li>
          ))}
        </ul>
      ) : <p>{t("payrollPanel.extrasNone")}</p>}
    </Part>
  );
}

// ── Advances ────────────────────────────────────────────────────────────────

const NOTE_MAX = 200;

function Advances({ d, setAsk, send }: PartProps) {
  const { t } = useTranslation();
  const partsLeft = usePartsLeft();
  const now = today();
  const begins = nextOpenMonth(now.slice(0, 7), d.paid_until);
  const planOf = (f: FormData) => ({ monthly: Number(f.get("monthly")), first_month: f.get("first_month") as string, note: (f.get("note") as string).trim() || null });
  const plan = (v?: Advance) => (
    <>
      <AmountField label={t("payrollPanel.advanceMonthly")} help={t("payrollPanel.advanceMonthlyHelp")} name="monthly" defaultValue={v?.monthly} required />
      <MonthField label={t("payrollPanel.advanceFirst")} name="first_month" first={v ? (v.first_month < now.slice(0, 7) ? v.first_month : now.slice(0, 7)) : now.slice(0, 7)} last={yearAhead(begins)} defaultValue={v?.first_month ?? begins} />
      <Field label={t("payrollPanel.advanceNote")} name="note" maxLength={NOTE_MAX} defaultValue={v?.note ?? ""} autoComplete="off" />
    </>
  );
  const add = () => setAsk({
    title: t("payrollPanel.advanceAsk", { name: d.name }), text: t("payrollPanel.advanceText"),
    fields: (
      <>
        <AmountField label={t("payrollPanel.amount")} name="amount" required />
        <Field label={t("payrollPanel.advanceOn")} name="given_on" type="date" defaultValue={now} max={now} required />
        {plan()}
      </>
    ),
    run: (f) => send(once(get(school.POST("/api/v1/staff/{user_id}/advances", {
      params: { path: { user_id: d.user_id } }, body: { given_on: f.get("given_on") as string, amount: Number(f.get("amount")), ...planOf(f) },
    })))),
  });
  const path = (v: Advance) => ({ params: { path: { id: v.id } } });
  const change = (v: Advance) => setAsk({
    title: t("payrollPanel.advanceChange"), text: t("payrollPanel.advanceLeft", { left: rupees(v.left) }), fields: plan(v),
    run: (f) => send(get(school.PUT("/api/v1/advances/{id}", { ...path(v), body: planOf(f) }))),
  });
  const giveBack = (v: Advance) => setAsk({
    title: t("payrollPanel.returnAsk"), text: t("payrollPanel.advanceLeft", { left: rupees(v.left) }),
    fields: (
      <>
        <AmountField label={t("payrollPanel.amount")} name="amount" max={v.left} required />
        <Field label={t("payrollPanel.returnOn")} name="on" type="date" defaultValue={now} min={v.given_on} max={now} required />
        <Field label={t("payrollPanel.advanceNote")} name="note" maxLength={NOTE_MAX} autoComplete="off" />
      </>
    ),
    run: (f) => send(once(get(school.POST("/api/v1/advances/{id}/returns", { ...path(v), body: { on: f.get("on") as string, amount: Number(f.get("amount")), note: (f.get("note") as string).trim() || null } })))),
  });
  const remove = (v: Advance) => setAsk({
    title: t("payrollPanel.advanceRemoveAsk"), text: t("payrollPanel.advanceSaid", { amount: rupees(v.amount), day: dayText(v.given_on) }), yes: t("payrollPanel.remove"), danger: true,
    run: () => send(get(school.DELETE("/api/v1/advances/{id}", path(v)))),
  });
  const takeBack = (v: Advance, r: Schema["AdvanceReturn"]) => setAsk({
    title: t("payrollPanel.returnRemoveAsk"), text: `${dayText(r.on)}, ${rupees(r.amount)}`, yes: t("payrollPanel.remove"), danger: true,
    run: () => send(get(school.DELETE("/api/v1/advances/{id}/returns/{return_id}", { params: { path: { id: v.id, return_id: r.id } } }))),
  });
  return (
    <Part title={t("payrollPanel.advances")} text={t("payrollPanel.advancesText")} button={d.may_change && <Button {...OUTLINE} onClick={add}><Plus aria-hidden /> {t("payrollPanel.advanceAdd")}</Button>}>
      {!d.advances.length && <p>{t("payrollPanel.advancesNone")}</p>}
      {/* What is still open comes first */}
      {[...d.advances.filter((v) => v.left > 0), ...d.advances.filter((v) => v.left <= 0)].map((v) => (
        <div key={v.id} className="grid min-w-0 gap-2 rounded-lg border p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <p className="font-semibold tabular-nums">{t("payrollPanel.advanceSaid", { amount: rupees(v.amount), day: dayText(v.given_on) })}</p>
            {v.left > 0 ? <b className="text-lg tabular-nums">{t("payrollPanel.advanceLeft", { left: rupees(v.left) })}</b> : <Badge variant="success">{t("payrollPanel.advanceDone")}</Badge>}
          </div>
          {v.note && <p className="break-words">{v.note}</p>}
          {v.left > 0 && <p className="text-muted-foreground">{t("payrollPanel.advancePlan", { monthly: rupees(v.monthly), month: monthText(v.first_month) })} {partsLeft(v.left, v.monthly)}</p>}
          {(v.cuts.length > 0 || v.returns.length > 0) && (
            <ul className="divide-y border-t">
              {v.cuts.map((c, i) => <li key={`cut-${i}`} className="flex min-h-11 items-center justify-between gap-4"><span>{t("payrollPanel.advanceCut", { month: monthText(c.month) })}</span><span className="tabular-nums">{rupees(c.amount)}</span></li>)}
              {v.returns.map((r) => (
                <li key={r.id} className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 py-1">
                  <span className="min-w-0 flex-1 basis-40 break-words">{t("payrollPanel.advanceCash", { day: dayText(r.on) })}{r.note && <span className="block text-sm text-muted-foreground">{r.note}</span>}</span>
                  <span className="tabular-nums">{rupees(r.amount)}</span>
                  {d.may_change && <Button variant="outline" size="icon" className="size-11" aria-label={`${t("payrollPanel.remove")}: ${dayText(r.on)}`} onClick={() => takeBack(v, r)}><Trash2 aria-hidden /></Button>}
                </li>
              ))}
            </ul>
          )}
          {d.may_change && (
            <div className="flex flex-wrap gap-2 empty:hidden">
              {v.left > 0 && <Button {...OUTLINE} onClick={() => giveBack(v)}><HandCoins aria-hidden /> {t("payrollPanel.returnAdd")}</Button>}
              {v.left > 0 && <Button {...OUTLINE} onClick={() => change(v)}><Pencil aria-hidden /> {t("app.change")}</Button>}
              {!v.cuts.length && !v.returns.length && <Button {...OUTLINE} onClick={() => remove(v)}><Trash2 aria-hidden /> {t("payrollPanel.remove")}</Button>}
            </div>
          )}
        </div>
      ))}
    </Part>
  );
}

// ── Payslips ────────────────────────────────────────────────────────────────

function Slips({ d }: { d: Pay }) {
  const { t } = useTranslation();
  return (
    <Part title={t("payrollPanel.payslips")} text={t("payrollPanel.payslipsText")}>
      {d.payslips.length ? (
        <ul className="divide-y">
          {d.payslips.map((s) => {
            const run = s.kind === "FINAL" ? `F${d.user_id}-${s.month}` : s.month;
            return (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
                <span className="min-w-0 flex-1 basis-40">
                  <b className="font-semibold">{monthText(s.month)}{s.kind === "FINAL" && `, ${t("pay.final")}`}</b>
                  <span className="block text-sm text-muted-foreground tabular-nums">{s.paid_on ? t("pay.paidOn", { day: dayText(s.paid_on), how: t(`pay.how.${s.paid_how ?? "BANK"}`) }) : t("pay.notPaidYet")}</span>
                </span>
                <b className="tabular-nums">{rupees(s.net)}</b>
                <Link to={`/admin/payroll/${run}/print?person=${d.user_id}`} className={buttonVariants(OUTLINE)}><Printer aria-hidden /> {t("payrollPanel.seeAndPrint")}</Link>
              </li>
            );
          })}
        </ul>
      ) : <p>{t("payrollPanel.payslipsNone")}</p>}
    </Part>
  );
}

// ── On the page of a staff member ───────────────────────────────────────────

/** The salary in one line, and the way to all of it */
export function SalarySection({ userId }: { userId: number }) {
  const { t } = useTranslation();
  const q = usePay(userId);
  const now = q.data ? salaryIn(q.data, today().slice(0, 7)) ?? q.data.salaries.at(-1) : undefined;
  return (
    <section className="grid min-w-0 gap-2 rounded-xl border p-4">
      <h3 className="font-semibold">{t("payrollPanel.salary")}</h3>
      {q.isError ? <FormError error={q.error} /> : (
        <p className="tabular-nums">
          {!q.data ? t("app.loading") : !q.data.details.paid_here ? t("payrollPanel.notHere") : now ? `${t("payrollPanel.aMonth", { amount: rupees(now.total) })}, ${t("payrollPanel.fromMonth", { month: monthText(now.from_month) })}` : t("payrollPanel.salaryNone")}
        </p>
      )}
      <Link to={`/admin/payroll/people/${userId}`} className={buttonVariants({ variant: "outline", className: "h-auto min-h-11 justify-self-start py-2 text-center whitespace-normal" })}>{t("payrollPanel.toPerson")}</Link>
    </section>
  );
}
