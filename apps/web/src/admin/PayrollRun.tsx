import { bankNeeds, dayText, isLost, monthText, onTop, rupees, rupeesMore } from "@vidya/shared";
import { useQuery } from "@tanstack/react-query";
import { Check, CircleAlert, CircleCheck, Plus, Printer, Trash2, Undo2 } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router";
import { Failure, get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { DataTable, Heading, SearchBox, type Columns } from "@/common/DataTable";
import { Field, SelectField } from "@/common/fields";
import { Note, today } from "@/common/modules";
import { Empty, Load } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelectOption } from "@/components/ui/native-select";
import { errorText, number, when } from "@/i18n";
import { cn } from "@/lib/utils";
import { Box, NoticeBox, ReasonField } from "./Attendance";
import { AmountField, BackTo, Choices, extraOf, ExtraFields, LeftOutList, Line, once } from "./PayParts";
import { loadPerson, loadRun, SlipView, useCutName, useOnTop } from "./Payslips";
import { may, useMe, useReload, uses } from "./session";

type Run = Schema["RunView"];
type Row = Schema["RunRow"];
type Who = { user_id: number; name: string };

/** What it is called in a question: "December 2026", or "the settlement of Ramesh Kumar" */
function useRunName() {
  const { t } = useTranslation();
  return (d: Run) => (d.kind === "FINAL" ? t("payrollPanel.finalOf", { name: d.rows[0]?.name ?? d.without_salary[0]?.name ?? d.run }) : monthText(d.month));
}

/** One month with everybody, or the final settlement of one person */
export function RunPage({ off }: { off: boolean }) {
  const { run = "" } = useParams();
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["admin", "payroll", "run", run], queryFn: () => loadRun(run) });
  return (
    <>
      <BackTo to="/admin/payroll">{t("payrollPanel.allMonths")}</BackTo>
      <Load q={q}>{(d) => <OneRun key={d.run} d={d} off={off} />}</Load>
    </>
  );
}

function OneRun({ d, off }: { d: Run; off: boolean }) {
  const { t } = useTranslation();
  const name = useRunName()(d);
  const reload = useReload();
  const [ask, setQuestion] = useState<Ask | null>(null);
  /** The button that asked */
  const [opener, setOpener] = useState<Element | null>(null);
  const setAsk = (next: Ask | null) => {
    if (next) setOpener(document.activeElement);
    setQuestion(next);
  };
  const [open, setOpen] = useState<number | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [search, setSearch] = useState("");
  const [refused, setRefused] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const isFinal = d.kind === "FINAL";
  const path = { params: { path: { run: d.run } } };
  const unpaid = d.rows.filter((r) => !r.paid_on);

  /** When something changed in between, the question is about numbers that are gone: it closes, and the page says why */
  const send = async (what: Promise<unknown>) => {
    setRefused("");
    try {
      await what;
    } catch (e) {
      // It may be done all the same. Without internet nobody should wait for the page before the error shows
      if (isLost(e)) void reload(); else await reload();
      if (e instanceof Failure && e.code === "payroll_changed") {
        setRefused(errorText(e));
        setAsk(null);
      }
      throw e;
    }
    await reload();
  };
  const sums = <Facts facts={[[t("payrollPanel.people"), number(d.totals.people)], [t("payrollPanel.netTotal"), rupees(d.totals.net)]]} />;
  const monthGoesOn = !isFinal && d.month === today().slice(0, 7);

  const check = () => setAsk({
    title: t("payrollPanel.checkAsk", { name }), text: t("payrollPanel.checkText"),
    fields: <>{sums}{monthGoesOn && <Note>{t("payrollPanel.monthGoesOn")}</Note>}</>,
    yes: t("payrollPanel.check"), said: t("payrollPanel.checked"),
    run: () => send(get(school.PUT("/api/v1/payroll/{run}/check", { ...path, body: { version: d.version } }))),
  });
  const uncheck = () => setAsk({
    title: t("payrollPanel.uncheckAsk", { name }), text: t("payrollPanel.uncheckText"),
    yes: t("payrollPanel.uncheck"),
    run: () => send(get(school.PUT("/api/v1/payroll/{run}/uncheck", path))),
  });
  const approve = () => setAsk({
    title: t("payrollPanel.approveAsk", { name }), text: t("payrollPanel.approveText"),
    fields: <>{sums}{monthGoesOn && <Note>{t("payrollPanel.monthGoesOn")}</Note>}</>,
    yes: t("payrollPanel.approve"), said: t("payrollPanel.approved"),
    run: () => send(get(school.PUT("/api/v1/payroll/{run}/approve", { ...path, body: { version: d.version } }))),
  });
  const reopen = () => setAsk({
    title: t("payrollPanel.reopenAsk", { name }), text: t("payrollPanel.reopenText"), danger: true,
    fields: <ReasonField />, yes: t("payrollPanel.reopen"),
    run: (f) => send(get(school.PUT("/api/v1/payroll/{run}/reopen", { ...path, body: { reason: f.get("reason") as string } }))),
  });
  const chosen = d.rows.filter((r) => picked.has(r.user_id));
  const pay = (rows: Row[] = chosen.filter((r) => !r.paid_on)) => setAsk({
    title: t("payrollPanel.payAsk"), text: t("payrollPanel.payText"),
    fields: <PayFields all={unpaid} chosen={rows} first={`${d.month}-01`} />,
    yes: t("payrollPanel.markPaid"), said: t("payrollPanel.markedPaid"),
    run: (f) => send(get(school.PUT("/api/v1/payroll/{run}/paid", {
      ...path, body: { user_ids: idsOf(f), paid_on: f.get("paid_on") as string, how: f.get("how") as Schema["PaidHow"], undo: false },
    }))),
    done: () => setPicked(new Set()),
  });
  const unpay = (rows: Row[]) => setAsk({
    title: t("payrollPanel.unpayAsk"), text: rows.map((r) => r.name).join(", "), danger: true,
    fields: <ReasonField />, yes: t("payrollPanel.unpay"),
    run: (f) => send(get(school.PUT("/api/v1/payroll/{run}/paid", { ...path, body: { user_ids: rows.map((r) => r.user_id), undo: true, reason: f.get("reason") as string } }))),
    done: () => setPicked(new Set()),
  });
  const addMany = () => setAsk({
    title: t("payrollPanel.manyAsk"), text: t("payrollPanel.manyText", { month: monthText(d.month) }),
    fields: <ManyFields all={d.rows} chosen={chosen} />,
    run: (f) => {
      const amount = Number(f.get("amount"));
      const body = { user_ids: idsOf(f), ...extraOf(f), ...(f.get("by") === "PERCENT" ? { percent: amount } : { amount }) };
      return send(once(get(school.POST("/api/v1/payroll/{month}/extras", { params: { path: { month: d.month } }, body }))));
    },
    done: () => setPicked(new Set()),
  });
  const addOne = (who: Who, first?: Schema["ExtraKind"]) => setAsk({
    title: t("payrollPanel.extraAsk"), text: `${who.name}, ${monthText(d.month)}`,
    fields: <><ExtraFields first={first} /><AmountField label={t("payrollPanel.amount")} name="amount" required /></>,
    run: (f) => send(once(get(school.POST("/api/v1/staff/{user_id}/extras", { params: { path: { user_id: who.user_id } }, body: { month: d.month, ...extraOf(f), amount: Number(f.get("amount")) } })))),
  });
  const actions = { addOne: d.status === "OPEN" && d.may.change ? addOne : undefined, setAsk, send };

  const found = d.rows.filter((r) => search.toLowerCase().split(/\s+/).every((w) => [r.name, r.login_id, r.job_title].join(" ").toLowerCase().includes(w)));
  const picks = !isFinal && ((d.status === "OPEN" && d.may.change) || d.may.mark_paid);
  const toggle = (rows: Row[], on: boolean) => setPicked((old) => {
    const next = new Set(old);
    for (const r of rows) if (on) next.add(r.user_id); else next.delete(r.user_id);
    return next;
  });
  const amount = (n: number, strong?: boolean) => <span className={cn("block text-right tabular-nums", strong && "font-bold")}>{rupees(n)}</span>;
  const right = (text: string) => () => <span className="block text-right">{text}</span>;
  const columns: Columns<Row> = [
    ...(picks ? [{
      id: "pick",
      header: () => <Checkbox checked={found.length > 0 && found.every((r) => picked.has(r.user_id))} onCheckedChange={(on: boolean) => toggle(found, on)} aria-label={t("payrollPanel.selectAll")} />,
      cell: ({ row: { original: r } }: { row: { original: Row } }) => <Checkbox checked={picked.has(r.user_id)} onCheckedChange={(on: boolean) => toggle([r], on)} aria-label={t("people.select", { name: r.name })} />,
    }] : []),
    {
      id: "name", header: t("people.name"),
      cell: ({ row: { original: r } }) => (
        <button className="block min-h-11 w-44 text-left break-words whitespace-normal sm:w-56" onClick={() => setOpen(r.user_id)} aria-label={t("payrollPanel.openSlip", { name: r.name })}>
          <span className="block font-semibold hover:text-primary">{r.name}</span>
          <span className="block text-sm text-muted-foreground">{[r.login_id, r.job_title].filter(Boolean).join(", ")}</span>
        </button>
      ),
    },
    { id: "days", header: right(t("payrollPanel.paidDays")), cell: ({ row: { original: r } }) => <span className="block text-right tabular-nums">{t("payrollPanel.nOf", { n: number(r.days.paid), all: number(r.days.in_month) })}</span> },
    { id: "unpaid", header: right(t("pay.day.unpaid")), cell: ({ row: { original: r } }) => <span className={cn("block text-right tabular-nums", r.days.unpaid ? "font-semibold" : "text-muted-foreground")}>{number(r.days.unpaid)}</span> },
    { id: "gross", header: right(t("payrollPanel.pay")), cell: ({ row }) => amount(row.original.gross) },
    { id: "cuts", header: right(t("pay.cuts")), cell: ({ row }) => amount(row.original.cuts) },
    { id: "net", header: right(t("payrollPanel.net")), cell: ({ row }) => amount(row.original.net, true) },
    {
      id: "last", header: right(t("payrollPanel.compared")),
      cell: ({ row: { original: r } }) => <span className="block text-right tabular-nums">{r.last_net == null ? "–" : rupeesMore(r.net, r.last_net) || t("payrollPanel.same")}</span>,
    },
    {
      id: "signs", header: t("payrollPanel.signs"),
      cell: ({ row: { original: r } }) => (
        <span className="flex max-w-56 min-w-28 flex-wrap gap-1.5">
          {r.warnings.length > 0 && <Badge>{t("payrollPanel.lookHere")}</Badge>}
          {r.notes.filter((n) => d.status !== "APPROVED" || n !== "EARNED_BEFORE").map((n) => <Badge key={n} variant="outline">{t(`payrollPanel.note.${n}`)}</Badge>)}
        </span>
      ),
    },
    ...(d.status === "APPROVED" ? [{
      id: "paid", header: t("payrollPanel.paid"),
      cell: ({ row: { original: r } }: { row: { original: Row } }) => <Paid of={r} />,
    }] : []),
  ];
  const sheets = `/admin/payroll/${d.run}/print`;
  const shown = d.rows.find((r) => r.user_id === open);

  return (
    <>
      <Heading title={isFinal ? t("payrollPanel.finalTitle", { name: d.rows[0]?.name ?? d.without_salary[0]?.name ?? "" }) : t("payrollPanel.monthTitle", { month: monthText(d.month) })} text={isFinal ? t("payrollPanel.finalText", { month: monthText(d.month) }) : undefined}>
        {d.status === "APPROVED" && <Link to={sheets} className={buttonVariants({ variant: "outline", className: "h-11" })}><Printer aria-hidden /> {t(isFinal ? "payrollPanel.printSlip" : "payrollPanel.printAll")}</Link>}
      </Heading>
      <h2 ref={heading} tabIndex={-1} className="sr-only">{name}</h2>
      {refused && <NoticeBox title={t("payrollPanel.notDone")} text={refused} lines={[]} onClose={() => setRefused("")} />}
      <Steps d={d} off={off} onCheck={check} onUncheck={uncheck} onApprove={approve} onReopen={reopen} onPay={() => pay()} />
      {d.status !== "APPROVED" && !off && <Look d={d} onOpen={setOpen} onCut={actions.addOne && ((who) => addOne(who, "OTHER_CUT"))} />}
      {isFinal && d.status === "APPROVED" && (d.rows[0]?.left_on ?? "9") < today() && <Note>{t("payrollPanel.onPaper")}</Note>}
      {isFinal && d.help && <Help d={d} help={d.help} actions={actions} />}
      {isFinal ? d.rows[0] && (
        <section className="grid min-w-0 gap-4 rounded-xl border p-4 md:p-6">
          <PersonSlip key={d.rows[0].user_id} d={d} row={d.rows[0]} actions={actions} onUnpay={unpay} />
        </section>
      ) : d.rows.length > 0 && (
        <section className="grid min-w-0 gap-3">
          <div className="flex flex-wrap gap-3">
            <SearchBox label={t("staffPanel.search")} onSearch={setSearch} />
            {actions.addOne && <Button variant="outline" className="h-11" onClick={addMany}><Plus aria-hidden /> {t("payrollPanel.many")}</Button>}
          </div>
          {picks && chosen.length > 0 && (
            <div className="sticky top-16 z-10 flex flex-wrap items-center gap-3 rounded-xl bg-black p-3 pl-5 text-white md:top-3">
              <b className="flex-1">{t("people.selected", { n: number(chosen.length) })}</b>
              {d.status === "OPEN" && <Button onClick={addMany}>{t("payrollPanel.many")}</Button>}
              {d.may.mark_paid && chosen.some((r) => !r.paid_on) && <Button onClick={() => pay()}>{t("payrollPanel.markPaid")}</Button>}
              {d.may.mark_paid && chosen.some((r) => r.paid_on) && <Button variant="outline" className="text-black" onClick={() => unpay(chosen.filter((r) => r.paid_on))}>{t("payrollPanel.unpay")}</Button>}
              <Button variant="outline" className="text-black" onClick={() => setPicked(new Set())}>{t("people.clear")}</Button>
            </div>
          )}
          {found.length ? <DataTable columns={columns} rows={found} id={(r) => r.user_id} /> : <Box><Empty title={t("people.none")} /></Box>}
        </section>
      )}
      {!d.rows.length && !d.without_salary.length && <Box><Empty title={t("error.nobody_to_pay")} /></Box>}
      {d.rows.length > 0 && <Totals d={d} />}
      <Dialog open={!!shown} onOpenChange={(o) => !o && setOpen(null)}>
        <DialogContent className="sm:max-w-2xl">
          {shown && (
            <>
              <DialogHeader>
                <DialogTitle className="pr-8 break-words">{shown.name}</DialogTitle>
                <DialogDescription>{[shown.login_id, shown.job_title, monthText(d.month)].filter(Boolean).join(", ")}</DialogDescription>
              </DialogHeader>
              <PersonSlip key={shown.user_id} d={d} row={shown} actions={actions} onUnpay={unpay} />
            </>
          )}
        </DialogContent>
      </Dialog>
      {/* After the last step the button that asked is gone */}
      <AskDialog ask={ask} onClose={() => setAsk(null)} finalFocus={() => (opener instanceof HTMLElement && opener.isConnected ? opener : heading.current)} />
    </>
  );
}

/** "Paid on 05/01/2027, bank" */
function Paid({ of: r }: { of: Pick<Row, "paid_on" | "paid_how"> }) {
  const { t } = useTranslation();
  if (!r.paid_on) return <span className="text-muted-foreground">{t("payrollPanel.notPaid")}</span>;
  return <span className="tabular-nums">{dayText(r.paid_on)}{r.paid_how && <span className="block text-sm text-muted-foreground">{t(`pay.how.${r.paid_how}`)}</span>}</span>;
}

function Facts({ facts }: { facts: [name: string, value: string][] }) {
  return (
    <dl className="grid gap-1 rounded-lg border p-3">
      {facts.map(([name, value]) => <div key={name} className="flex justify-between gap-4"><dt>{name}</dt><dd className="font-bold tabular-nums">{value}</dd></div>)}
    </dl>
  );
}

// ── Where it stands: check, approve, pay ────────────────────────────────────

function Steps({ d, off, onCheck, onUncheck, onApprove, onReopen, onPay }: { d: Run; off: boolean; onCheck: () => void; onUncheck: () => void; onApprove: () => void; onReopen: () => void; onPay: () => void }) {
  const { t } = useTranslation();
  const { paid, people } = d.totals;
  const checked = d.status !== "OPEN";
  const approved = d.status === "APPROVED";
  const leaves = d.rows[0]?.left_on ?? d.without_salary[0]?.left_on ?? "";
  const waits = (right: Schema["Permission"]) => (off ? undefined : t("payrollPanel.waitsFor", { right: t(`rights.${right}.name`) }));
  /** What is in the way for everybody, else who can do it */
  const notYet = (right: Schema["Permission"]) => !d.not_yet ? waits(right)
    : d.not_yet === "last_day_ahead" ? t("payrollPanel.lastDayAhead", { day: dayText(leaves) }) : t(`error.${d.not_yet}`);
  const by = (who?: string | null, at?: string | null) => who && at && t("payrollPanel.by", { who, at: when(at) });
  return (
    <ol className="grid gap-3 lg:grid-cols-3">
      <Step n={1} name={t("payrollPanel.step.check")} state={checked ? "done" : "now"}>
        <p className="break-words">{checked ? by(d.checked_by, d.checked_at) : t("payrollPanel.step.checkText")}</p>
        {!checked && (d.may.check ? <Button className="h-11 justify-self-start" onClick={onCheck}><Check aria-hidden /> {t("payrollPanel.check")}</Button>
          : <p className="font-semibold">{notYet("PREPARE_PAYROLL")}</p>)}
        {d.may.uncheck && <Button variant="outline" className="h-11 justify-self-start" onClick={onUncheck}><Undo2 aria-hidden /> {t("payrollPanel.uncheck")}</Button>}
      </Step>
      <Step n={2} name={t("payrollPanel.step.approve")} state={approved ? "done" : checked ? "now" : "later"}>
        <p className="break-words">{approved ? by(d.approved_by, d.approved_at) : t("payrollPanel.step.approveText")}</p>
        {checked && !approved && (d.changed ? <Note>{t("payrollPanel.checkAgain")}</Note>
          : d.may.approve ? <Button className="h-11 justify-self-start" onClick={onApprove}><Check aria-hidden /> {t("payrollPanel.approve")}</Button>
          : <p className="font-semibold">{notYet("APPROVE_PAYROLL")}</p>)}
        {d.may.reopen && (paid ? <p className="text-sm text-muted-foreground">{t("payrollPanel.reopenFirst")}</p>
          : <Button variant="outline" className="h-11 justify-self-start" onClick={onReopen}><Undo2 aria-hidden /> {t("payrollPanel.reopen")}</Button>)}
      </Step>
      <Step n={3} name={t("payrollPanel.step.pay")} state={approved ? (paid >= people ? "done" : "now") : "later"}>
        <p>{!approved ? t("payrollPanel.step.payText") : paid >= people ? t("payrollPanel.allPaid") : t("payrollPanel.paidOf", { n: number(paid), all: number(people) })}</p>
        {approved && paid < people && (d.may.mark_paid
          ? <><p className="text-sm text-muted-foreground">{t("payrollPanel.step.payText")}</p><Button className="h-11 justify-self-start" onClick={onPay}><Check aria-hidden /> {t("payrollPanel.markPaid")}</Button></>
          : <p className="font-semibold">{waits("PREPARE_PAYROLL")}</p>)}
      </Step>
    </ol>
  );
}

function Step({ n, name, state, children }: { n: number; name: string; state: "done" | "now" | "later"; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <li aria-current={state === "now" ? "step" : undefined} className={cn("flex min-w-0 items-start gap-3 rounded-xl border p-4", state === "now" && "border-2 border-primary", state === "later" && "text-muted-foreground")}>
      <span aria-hidden className={cn("flex size-9 shrink-0 items-center justify-center rounded-full border-2 font-bold", state === "done" ? "border-black bg-black text-white" : state === "now" ? "border-primary bg-primary text-white" : "border-input")}>
        {state === "done" ? <Check className="size-5" strokeWidth={3} /> : n}
      </span>
      <div className="grid min-w-0 flex-1 gap-2">
        <h2 className="pt-1 text-lg leading-tight font-bold">{name}{state === "done" && <span className="sr-only"> ({t("app.done")})</span>}</h2>
        {children}
      </div>
    </li>
  );
}

// ── What to look at first ───────────────────────────────────────────────────

/** So many names stand open, more behind a line to press */
const NAMES = 8;

function Look({ d, onOpen, onCut }: { d: Run; onOpen: (user: number) => void; onCut?: (who: Who) => void }) {
  const { t } = useTranslation();
  const me = useMe();
  const { rows } = d;
  const single = d.kind === "FINAL";
  const link = "inline-flex min-h-9 items-center text-left font-semibold underline underline-offset-4 hover:text-primary";
  // The slip of a settlement stands on the page already
  const person = (r: Row, more: string) => ({ key: r.user_id, text: <>{single ? <b className="font-semibold">{r.name}</b> : <button className={link} onClick={() => onOpen(r.user_id)}>{r.name}</button>}{more}</> });
  const days = (r: Row, n: number) => person(r, `, ${t("payrollPanel.daysN", { n: number(n) })}`);
  const unmarked = rows.filter((r) => r.unmarked > 0);
  const cutLater = rows.filter((r) => r.after_last > 0);
  const paidLater = rows.filter((r) => r.after_last < 0);
  const items: { title: string; text?: string; list?: { key: number; text: ReactNode }[]; more?: ReactNode }[] = [];
  if (d.changed) items.push({ title: t("payrollPanel.changed"), text: t("payrollPanel.changedText") });
  if (d.without_salary.length) items.push({
    title: t("payrollPanel.look.noSalary", { n: number(d.without_salary.length) }), text: t("payrollPanel.look.noSalaryText"),
    list: d.without_salary.map((p) => ({ key: p.user_id, text: <><Link className={link} to={`/admin/payroll/people/${p.user_id}`}>{p.name}</Link> ({[p.login_id, p.job_title].filter(Boolean).join(", ")})</> })),
  });
  if (unmarked.length) items.push({
    title: t("payrollPanel.look.unmarked", { n: number(unmarked.length) }), text: t("payrollPanel.look.unmarkedText"),
    list: unmarked.map((r) => days(r, r.unmarked)),
    more: may(me, "SEE_STAFF_ATTENDANCE") && uses(me, "STAFF_ATTENDANCE") && <Link className={buttonVariants({ variant: "outline", className: "h-11" })} to={`/admin/staff-attendance?view=month&month=${d.month}`}>{t("payrollPanel.look.toAttendance")}</Link>,
  });
  if (d.waiting_leaves) items.push({
    title: t("payrollPanel.look.leaves", { n: number(d.waiting_leaves) }), text: t("payrollPanel.look.leavesText"),
    more: may(me, "SEE_STAFF_LEAVE") && <Link className={buttonVariants({ variant: "outline", className: "h-11" })} to="/admin/staff-leave">{t("payrollPanel.look.toLeave")}</Link>,
  });
  if (cutLater.length) items.push({
    title: t("payrollPanel.look.after", { n: number(cutLater.length) }), text: t("payrollPanel.look.afterText"),
    list: cutLater.map((r) => {
      const { key, text } = days(r, r.after_last);
      return { key, text: <>{text} {onCut && <Button variant="outline" size="sm" className="ml-2" onClick={() => onCut(r)}>{t("payrollPanel.look.cut")}<span className="sr-only">: {r.name}</span></Button>}</> };
    }),
  });
  if (paidLater.length) items.push({
    title: t("payrollPanel.look.tooMuch", { n: number(paidLater.length) }), text: t("payrollPanel.look.tooMuchText"),
    list: paidLater.map((r) => days(r, -r.after_last)),
  });
  if (d.left_out.length) items.push({
    title: t("payrollPanel.look.leftOut", { n: number(d.left_out.length) }), text: t("payrollPanel.look.leftOutText"),
    more: <LeftOutList of={d.left_out} />,
  });
  const warned = rows.filter((r) => r.warnings.length);
  if (warned.length) items.push({
    title: t("payrollPanel.look.warned", { n: number(warned.length) }),
    list: warned.map((r) => person(r, `: ${r.warnings.map((w) => t(`payrollPanel.warning.${w.kind}`, { amount: "amount" in w ? rupees(w.amount) : "" })).join(" ")}`)),
  });
  const before = rows.filter((r) => r.notes.includes("EARNED_BEFORE"));
  if (before.length) items.push({
    title: t("payrollPanel.look.before", { n: number(before.length) }), text: t("payrollPanel.look.beforeText"),
    list: before.map((r) => ({ key: r.user_id, text: <Link className={link} to={`/admin/payroll/people/${r.user_id}`}>{r.name}</Link> })),
  });
  if (d.notes.includes("TAX_RATES_NOT_RENEWED")) items.push({ title: t("payrollPanel.look.oldTax"), text: t("payrollPanel.look.oldTaxText") });
  if (!items.length) return (
    <p className="flex items-start gap-3 rounded-xl border p-4 font-semibold"><CircleCheck className="size-6 shrink-0 text-success" aria-hidden /> {t("payrollPanel.look.nothing")}</p>
  );
  return (
    <section className="grid min-w-0 gap-1 rounded-xl border p-4 md:p-5">
      <h2 className="text-xl font-bold">{t("payrollPanel.look.title")}</h2>
      <ul className="divide-y">
        {items.map(({ title, text, list, more }) => {
          const names = list && <ul className="grid gap-1">{list.map((x) => <li key={x.key} className="min-w-0 break-words tabular-nums">{x.text}</li>)}</ul>;
          return (
            <li key={title} className="flex items-start gap-3 py-3">
              <CircleAlert className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
              <div className="grid min-w-0 flex-1 justify-items-start gap-1.5">
                <h3 className="font-bold">{title}</h3>
                {text && <p className="max-w-prose text-muted-foreground">{text}</p>}
                {list && list.length > NAMES ? <details><summary className="flex min-h-11 cursor-pointer items-center font-semibold">{t("payrollPanel.look.names", { n: number(list.length) })}</summary>{names}</details> : names}
                {more}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ── One person ──────────────────────────────────────────────────────────────

type Actions = { addOne?: (who: Who, first?: Schema["ExtraKind"]) => void; setAsk: (ask: Ask) => void; send: (what: Promise<unknown>) => Promise<void> };

/** Shared by the slip and the suggestion for a settlement: what was typed in for this month */
const usePerson = (d: Run, userId: number) => useQuery({ queryKey: ["admin", "payroll", "run", d.run, d.version, d.status, userId], queryFn: () => loadPerson(d.run, userId), enabled: userId > 0 });

function PersonSlip({ d, row, actions: { addOne, setAsk, send }, onUnpay }: { d: Run; row: Row; actions: Actions; onUnpay: (rows: Row[]) => void }) {
  const { t } = useTranslation();
  const q = usePerson(d, row.user_id);
  const link = buttonVariants({ variant: "outline", className: "h-auto min-h-11 py-2 whitespace-normal" });
  const remove = (x: Schema["ExtraRow"]) => setAsk({
    title: t("payrollPanel.removeAsk", { name: x.name }), text: `${row.name}, ${rupees(x.amount)}`, yes: t("payrollPanel.remove"), danger: true,
    run: () => send(get(school.DELETE("/api/v1/payroll/extras/{id}", { params: { path: { id: x.id } } }))),
  });
  return (
    <Load q={q}>
      {(p) => (
        <>
          {p.paid_on && (
            <p className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 font-semibold">
              <span>{t("pay.paidOn", { day: dayText(p.paid_on), how: t(`pay.how.${p.paid_how ?? "BANK"}`) })}</span>
              {d.may.mark_paid && <Button variant="outline" className="h-11" onClick={() => onUnpay([row])}><Undo2 aria-hidden /> {t("payrollPanel.unpay")}</Button>}
            </p>
          )}
          <SlipView slip={p.slip} unmarked={d.status === "APPROVED" ? 0 : p.unmarked} rules={d.rules} />
          {addOne && p.extras.length > 0 && (
            <section>
              <h3 className="font-bold">{t("payrollPanel.typedIn")}</h3>
              {p.extras.some((x) => x.month !== d.month) && <p className="text-muted-foreground">{t("payrollPanel.typedLater")}</p>}
              <ul className="divide-y">
                {p.extras.map((x) => (
                  <li key={x.id} className="flex items-center justify-between gap-3 py-1.5">
                    <span className="min-w-0 break-words tabular-nums">{x.name}, {x.month !== d.month && `${monthText(x.month)}, `}{rupees(x.amount)}</span>
                    <Button variant="outline" className="h-11" onClick={() => remove(x)}><Trash2 aria-hidden /> {t("payrollPanel.remove")}<span className="sr-only">: {x.name}</span></Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="flex flex-wrap gap-2">
            {addOne && <Button variant="outline" className="h-11" onClick={() => addOne(row)}><Plus aria-hidden /> {t("payrollPanel.extra")}</Button>}
            {d.status === "APPROVED" && <Link className={link} to={`/admin/payroll/${d.run}/print?person=${row.user_id}`}><Printer aria-hidden /> {t("payrollPanel.printSlip")}</Link>}
            <Link className={link} to={`/admin/payroll/people/${row.user_id}`}>{t("payrollPanel.toPerson")}</Link>
          </div>
        </>
      )}
    </Load>
  );
}

/** For somebody who leaves: until when the pay is due, and the gratuity that the server suggests. One press enters it. */
function Help({ d, help, actions: { addOne, setAsk, send } }: { d: Run; help: Schema["FinalHelp"]; actions: Actions }) {
  const { t } = useTranslation();
  const row = d.rows[0];
  const q = usePerson(d, row?.user_id ?? 0);
  if (!row) return null;
  const { gratuity, gratuity_from: from } = help;
  const there = q.data?.slip.earned.some((x) => x.kind === "GRATUITY");
  const late = help.wages_due_on < today();
  const add = () => setAsk({
    title: t("payrollPanel.gratuityAsk"), text: t("payrollPanel.gratuityAskText", { name: row.name, amount: rupees(gratuity ?? 0) }),
    yes: t("payrollPanel.gratuityAdd"),
    run: () => send(once(get(school.POST("/api/v1/staff/{user_id}/extras", {
      params: { path: { user_id: row.user_id } }, body: { month: d.month, kind: "GRATUITY", name: t("pay.kind.GRATUITY"), amount: gratuity ?? 0 },
    })))),
  });
  return (
    <section className="grid gap-4 rounded-xl border p-4 md:grid-cols-2 md:p-5">
      <div className="grid content-start gap-1">
        <h2 className="font-bold">{t("payrollPanel.due")}</h2>
        <p className={cn("text-xl font-bold tabular-nums", late && "text-destructive")}>{dayText(help.wages_due_on)}</p>
        <p className="text-muted-foreground">{t(late ? "payrollPanel.dueOver" : "payrollPanel.dueText")}</p>
      </div>
      <div className="grid content-start justify-items-start gap-1">
        <h2 className="font-bold">{t("pay.kind.GRATUITY")}</h2>
        <p className="text-xl font-bold tabular-nums">{gratuity == null ? "–" : rupees(gratuity)}</p>
        <p className="text-muted-foreground">
          {gratuity == null ? t("payrollPanel.gratuityNoDate")
            : t(gratuity ? "payrollPanel.gratuityWhy" : "payrollPanel.gratuityNone", { from: from && dayText(from), to: row.left_on && dayText(row.left_on) })}
        </p>
        {from && row.joined_on && from > row.joined_on && <p className="text-muted-foreground">{t("payrollPanel.gratuitySince", { from: dayText(from), joined: dayText(row.joined_on) })}</p>}
        {!!gratuity && (there ? <p className="flex items-center gap-2 font-semibold"><Check className="size-5 text-success" aria-hidden /> {t("payrollPanel.gratuityThere")}</p>
          : addOne && q.data && <Button className="mt-1 h-11" onClick={add}><Plus aria-hidden /> {t("payrollPanel.gratuityAdd")}</Button>)}
      </div>
    </section>
  );
}

// ── All together ────────────────────────────────────────────────────────────

function Totals({ d }: { d: Run }) {
  const { t } = useTranslation();
  const cutName = useCutName();
  const top = useOnTop()(d.totals.employer);
  const { sum, parts } = bankNeeds(d.totals);
  const box = "min-w-0 rounded-xl border p-4 md:p-5";
  const bank = (
    <div className={cn(box, "border-black bg-black text-white")}>
      <h3 className="font-semibold">{t("payrollPanel.bank")}</h3>
      <p className="text-3xl font-bold break-words tabular-nums">{rupees(sum)}</p>
      <ul className="mt-2 divide-y divide-white/30">
        {parts.map(([to, amount]) => <li key={to} className="flex items-baseline justify-between gap-4 py-2"><span className="min-w-0 break-words">{t(`payrollPanel.to.${to}`)}</span><span className="shrink-0 tabular-nums">{rupees(amount)}</span></li>)}
      </ul>
      <p className="mt-2 text-sm">{t("payrollPanel.bankText")}</p>
    </div>
  );
  // Of one person the slip has all the rest
  if (d.kind === "FINAL") return bank;
  return (
    <section className="grid min-w-0 gap-3">
      <h2 className="text-xl font-bold">{t("payrollPanel.together")}</h2>
      <div className="grid items-start gap-3 lg:grid-cols-3">
        <div className={box}>
          <h3 className="font-bold">{t("payrollPanel.salaries")}</h3>
          <ul className="divide-y">
            <Line name={t("pay.gross")} amount={d.totals.gross} />
            {d.totals.cuts.map((c) => <Line key={c.kind} minus name={cutName(c)} amount={c.amount} />)}
            <Line strong name={t("payrollPanel.netTotal")} amount={d.totals.net} />
          </ul>
        </div>
        <div className={box}>
          <h3 className="font-bold">{t("pay.onTop")}</h3>
          {top.length ? (
            <ul className="divide-y">
              {top.map((x) => <Line key={x.key} name={x.name} amount={x.amount} />)}
              <Line strong name={t("payrollPanel.sum")} amount={onTop(d.totals.employer)} />
            </ul>
          ) : <p className="py-2 text-muted-foreground">{t("payrollPanel.nothingOnTop")}</p>}
        </div>
        {bank}
      </div>
    </section>
  );
}

// ── Questions about many people ─────────────────────────────────────────────

const idsOf = (f: FormData) => (f.get("ids") as string).split(",").filter(Boolean).map(Number);

/** Everybody, or those who are ticked in the table. `ids` of the form. */
function WhoFields({ all, chosen, everybody }: { all: Row[]; chosen: Row[]; everybody: string }) {
  const { t } = useTranslation();
  const [who, setWho] = useState(chosen.length ? "CHOSEN" : "ALL");
  const rows = who === "ALL" ? all : chosen;
  return (
    <>
      <input type="hidden" name="ids" value={rows.map((r) => r.user_id).join()} />
      {chosen.length > 0 && chosen.length < all.length
        ? <Choices label={t("payrollPanel.forWhom")} value={who} onChange={setWho} options={[["CHOSEN", t("payrollPanel.chosenN", { n: number(chosen.length) })], ["ALL", `${everybody}: ${number(all.length)}`]]} />
        : <p className="font-semibold">{everybody}: {number(all.length)}</p>}
      {rows.length <= NAMES && <p className="text-sm break-words text-muted-foreground">{rows.map((r) => r.name).join(", ")}</p>}
      {!chosen.length && <p className="text-sm text-muted-foreground">{t("payrollPanel.tickHelp")}</p>}
    </>
  );
}

function PayFields({ all, chosen, first }: { all: Row[]; chosen: Row[]; first: string }) {
  const { t } = useTranslation();
  const now = today();
  return (
    <>
      <WhoFields all={all} chosen={chosen} everybody={t("payrollPanel.everybodyUnpaid")} />
      <Field label={t("payrollPanel.paidOnDay")} name="paid_on" type="date" defaultValue={now} min={first} max={now} required />
      <SelectField label={t("payrollPanel.how")} name="how" defaultValue="BANK">
        {(["BANK", "CASH", "CHEQUE"] as const).map((x) => <NativeSelectOption key={x} value={x}>{t(`pay.how.${x}`)}</NativeSelectOption>)}
      </SelectField>
    </>
  );
}

function ManyFields({ all, chosen }: { all: Row[]; chosen: Row[] }) {
  const { t } = useTranslation();
  const [by, setBy] = useState<"AMOUNT" | "PERCENT">("AMOUNT");
  return (
    <>
      <WhoFields all={all} chosen={chosen} everybody={t("payrollPanel.everybody")} />
      <ExtraFields />
      <input type="hidden" name="by" value={by} />
      <Choices label={t("payrollPanel.howMuch")} value={by} onChange={setBy} options={[["AMOUNT", t("payrollPanel.sameAmount")], ["PERCENT", t("payrollPanel.percentOf")]]} />
      {by === "AMOUNT" ? <AmountField key="amount" label={t("payrollPanel.amount")} name="amount" required />
        : <AmountField key="percent" label={t("payrollPanel.percent")} help={t("payrollPanel.percentHelp")} name="amount" max={1000} required />}
    </>
  );
}
