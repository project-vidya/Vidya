import { dayText, monthText, paymentKey, periodMonths, rupees } from "@vidya/shared";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { BellRing, HandCoins, Undo2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, NavLink, Route, Routes, useNavigate, useParams, useSearchParams } from "react-router";
import { get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { DataTable, Heading, PAGE_SIZE, Pager, SearchBox, type Columns } from "@/common/DataTable";
import { AreaField, Field, SelectField } from "@/common/fields";
import { Empty, Load } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelectOption } from "@/components/ui/native-select";
import { localName, number, when } from "@/i18n";
import { cn } from "@/lib/utils";
import { Box } from "./Attendance";
import { FeeReceiptPage } from "./FeeReceipt";
import { FeeSetupPage } from "./FeeSetup";
import { may, orNothing, useMe, useReload, uses } from "./session";

// Fees records: what is left to pay, the fee desk, a student's account and the set-up. Plan: docs/FEES.md

type Due = Schema["DueView"];
/** Today in India, where the server counts the days. */
const indiaToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

export type ToPay = Schema["ToPay"];

/** Such as "April 2026", "Oct 2026 - Dec 2026", or the cycle of a yearly fee. */
export function usePeriod() {
  const { t } = useTranslation();
  return (d: Pick<Due, "cycle" | "period_start">) => {
    const months = periodMonths(d.cycle, d.period_start);
    if (!months) return t(`fees.cycle.${d.cycle}`);
    return months.map(monthText).join(" - ");
  };
}

/** The page of fees, with its tabs. Each tab also opens alone, by its address. */
export function FeesPages() {
  const { t } = useTranslation();
  const me = useMe();
  const off = !uses(me, "FEE_RECORDS");
  const tabs = [
    { to: "/admin/fees", text: t("fees.tab.dues"), end: true },
    { to: "/admin/fees/desk", text: t("fees.tab.desk"), show: may(me, "COLLECT_FEES") },
    { to: "/admin/fees/setup", text: t("fees.tab.setup") },
  ].filter((x) => x.show !== false);
  return (
    <>
      {off && <p className="rounded-xl bg-black p-5 text-white">{t("moduleOff.look")}</p>}
      <nav aria-label={t("nav.fees")} className="flex flex-wrap gap-2 print:hidden">
        {tabs.map((x) => (
          <NavLink key={x.to} to={x.to} end={x.end} className={({ isActive }) => cn(buttonVariants({ variant: isActive ? "default" : "outline" }), "h-11")}>
            {x.text}
          </NavLink>
        ))}
      </nav>
      <Routes>
        <Route index element={<DuesPage off={off} />} />
        <Route path="desk" element={<DeskPage off={off} />} />
        <Route path="setup" element={<FeeSetupPage off={off} />} />
        <Route path="students/:id" element={<StudentFeesPage off={off} />} />
        <Route path="receipts/:id" element={<FeeReceiptPage />} />
        <Route path="*" element={<Navigate to="/admin/fees" replace />} />
      </Routes>
    </>
  );
}

// ── The day at a glance ─────────────────────────────────────────────────────

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1 rounded-xl border p-4">
      <p className="text-muted-foreground">{label}</p>
      <p className="text-2xl font-bold tabular-nums break-words">{value}</p>
    </div>
  );
}

const loadSummary = (off: boolean) =>
  get(school.GET("/api/v1/fees/summary")).catch(orNothing<Schema["FeeSummary"] | null>(off, null));

export const useFeeSummary = (enabled = true) => {
  const off = !uses(useMe(), "FEE_RECORDS");
  return useQuery({ queryKey: ["admin", "fees", "summary", off], queryFn: () => loadSummary(off), enabled });
};

function Glance() {
  const { t } = useTranslation();
  const q = useFeeSummary();
  return (
    <Load q={q}>
      {(s) => s && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Stat label={t("fees.takenToday")} value={rupees(s.taken_today)} />
          <Stat label={t("fees.stillDue")} value={rupees(s.still_due)} />
          <Stat label={t("fees.familiesLate")} value={number(s.families_late)} />
        </div>
      )}
    </Load>
  );
}

// ── Who has to pay ──────────────────────────────────────────────────────────

function LateBadge() {
  const { t } = useTranslation();
  return <Badge variant="default" className="h-7 px-3 text-sm">{t("fees.late")}</Badge>;
}

function DuesPage({ off }: { off: boolean }) {
  const { t } = useTranslation();
  const me = useMe();
  const reload = useReload();
  const [params, setParams] = useSearchParams();
  const [ask, setAsk] = useState<Ask | null>(null);
  const page = Number(params.get("page")) || 1;
  const class_id = Number(params.get("class")) || undefined;
  const late = params.get("late") === "1";
  const q = params.get("q") ?? "";
  const set = (change: Record<string, string | null>) => setParams((old) => {
    const next = new URLSearchParams(old);
    if (!("page" in change)) next.delete("page");
    for (const [k, v] of Object.entries(change)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    return next;
  }, { replace: true });
  const classes = useQuery({ queryKey: ["admin", "classes"], queryFn: () => get(school.GET("/api/v1/classes")) });
  const query = { class_id, late, q: q || undefined, page, size: PAGE_SIZE };
  const dues = useQuery({
    queryKey: ["admin", "fees", "dues", query, off],
    queryFn: () => get(school.GET("/api/v1/fee-dues", { params: { query } })).catch(orNothing<Schema["DuesList"]>(off, { rows: [], total: 0, to_pay: 0 })),
    placeholderData: keepPreviousData,
  });
  const collects = !off && may(me, "COLLECT_FEES");
  const remindLate = () => setAsk({
    title: t("fees.remindLate"), text: t("fees.remindLateText"), yes: t("fees.remindYes"),
    run: async () => {
      const r = await get(school.POST("/api/v1/fee-reminders", { body: { late: true } }));
      setAsk(null);
      reload();
      return r;
    },
    said: t("fees.reminded"),
  });
  const columns: Columns<Schema["DueStudent"]> = [
    {
      id: "name", header: t("people.name"),
      cell: ({ row: { original: r } }) => (
        <Link to={`/admin/fees/students/${r.student_id}`} className="block min-h-11 max-w-64 min-w-36 py-1">
          <span className="block font-semibold break-words text-primary underline underline-offset-4">{localName(r)}</span>
          <span className="block text-sm text-muted-foreground tabular-nums">{r.admission_no}</span>
        </Link>
      ),
    },
    { id: "class", header: t("people.class"), cell: ({ row: { original: r } }) => <span className="tabular-nums">{r.section_name}</span> },
    { id: "pay", header: t("fees.toPay"), cell: ({ row: { original: r } }) => <b className="tabular-nums">{rupees(r.to_pay.now)}</b> },
    {
      id: "day", header: t("fees.lastDay"),
      cell: ({ row: { original: r } }) => (
        <span className="flex flex-wrap items-center gap-2 tabular-nums">
          {r.to_pay.last_day ? dayText(r.to_pay.last_day) : "-"}
          {r.to_pay.late && <LateBadge />}
        </span>
      ),
    },
    { id: "reminded", header: t("fees.reminder"), cell: ({ row: { original: r } }) => <>{r.reminded_today ? t("fees.remindedToday") : "-"}</> },
  ];
  return (
    <>
      <Heading title={t("nav.fees")} text={t("fees.duesText")}>
        {collects && <Button variant="outline" className="h-11" onClick={remindLate}><BellRing aria-hidden /> {t("fees.remindLate")}</Button>}
      </Heading>
      <Glance />
      <div className="grid gap-3 md:grid-cols-[minmax(0,16rem)_minmax(0,16rem)_minmax(0,1fr)] md:items-end">
        <SelectField label={t("people.class")} value={class_id ?? ""} onChange={(e) => set({ class: e.target.value || null })}>
          <NativeSelectOption value="">{t("app.all")}</NativeSelectOption>
          {(classes.data ?? []).map((c) => <NativeSelectOption key={c.id} value={c.id}>{c.name}</NativeSelectOption>)}
        </SelectField>
        <SelectField label={t("fees.show")} value={late ? "1" : ""} onChange={(e) => set({ late: e.target.value || null })}>
          <NativeSelectOption value="">{t("fees.everybodyDue")}</NativeSelectOption>
          <NativeSelectOption value="1">{t("fees.onlyLate")}</NativeSelectOption>
        </SelectField>
        <SearchBox label={t("fees.search")} first={q} onSearch={(text) => set({ q: text || null })} />
      </div>
      <Load q={dues}>
        {(d) => d.rows.length || page > 1 ? (
          <>
            <p className="font-semibold">{t("fees.duesTotal", { n: number(d.total), sum: rupees(d.to_pay) })}</p>
            <DataTable columns={columns} rows={d.rows} id={(r) => r.student_id} stale={dues.isPlaceholderData} />
            <Pager page={page} total={d.total} onPage={(p) => set({ page: String(p) })} />
          </>
        ) : <Box><Empty title={t("fees.nothingDue")} text={off ? undefined : t("fees.nothingDueText")} /></Box>}
      </Load>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

// ── The fee desk ────────────────────────────────────────────────────────────

const MODE_ICON: Record<string, string> = { CASH: "₹" };

function DeskPage({ off }: { off: boolean }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const found = useQuery({
    queryKey: ["admin", "fees", "find", search],
    queryFn: () => get(school.GET("/api/v1/students", { params: { query: { search, size: 8 } } })),
    enabled: search.length >= 2,
  });
  const day = useQuery({
    queryKey: ["admin", "fees", "day", page, off],
    queryFn: () => get(school.GET("/api/v1/fee-payments", { params: { query: { page, size: PAGE_SIZE } } })).catch(orNothing<Schema["DayPayments"] | null>(off, null)),
    placeholderData: keepPreviousData,
  });
  const columns: Columns<Schema["DayPayment"]> = [
    {
      id: "receipt", header: t("fees.receipt"),
      cell: ({ row: { original: p } }) => p.receipt_id ? (
        <Link to={`/admin/fees/receipts/${p.receipt_id}`} className="font-semibold text-primary underline underline-offset-4 tabular-nums">{p.receipt_no}</Link>
      ) : "-",
    },
    {
      id: "name", header: t("people.name"),
      cell: ({ row: { original: p } }) => (
        <Link to={`/admin/fees/students/${p.student_id}`} className="block max-w-64 min-w-32">
          <span className="block font-semibold break-words">{p.name}</span>
          <span className="block text-sm text-muted-foreground tabular-nums">{p.section_name ?? p.admission_no}</span>
        </Link>
      ),
    },
    { id: "amount", header: t("fees.amount"), cell: ({ row: { original: p } }) => <b className="tabular-nums">{rupees(p.amount)}</b> },
    { id: "mode", header: t("fees.mode"), cell: ({ row: { original: p } }) => <>{MODE_ICON[p.mode] ?? ""} {t(`fees.modes.${p.mode}`)}{p.reference && <span className="block text-sm text-muted-foreground">{p.reference}</span>}</> },
    { id: "kind", header: t("audit.field.status"), cell: ({ row: { original: p } }) => <>{p.kind === "REVERSAL" ? t("fees.reversal") : p.cancelled ? t("fees.cancelled") : t("fees.paid")}</> },
    { id: "by", header: t("fees.takenBy"), cell: ({ row: { original: p } }) => <>{p.received_by ?? "-"}<span className="block text-sm text-muted-foreground tabular-nums">{when(p.created_at)}</span></> },
  ];
  return (
    <>
      <Heading title={t("fees.deskTitle")} text={t("fees.deskText")} />
      <section className="grid gap-3 rounded-xl border p-4">
        <SearchBox label={t("fees.findStudent")} onSearch={setSearch} />
        {search.length >= 2 && (
          <Load q={found}>
            {(f) => f.rows.length ? (
              <ul className="grid gap-2 sm:grid-cols-2">
                {f.rows.map((s) => (
                  <li key={s.id}>
                    <Link to={`/admin/fees/students/${s.id}`} className={cn(buttonVariants({ variant: "outline" }), "h-auto min-h-11 w-full justify-start py-2 text-left whitespace-normal")}>
                      <HandCoins aria-hidden />
                      <span className="min-w-0">
                        <span className="block font-semibold break-words">{localName(s)}</span>
                        <span className="block text-sm text-muted-foreground tabular-nums">{s.student_id}{s.class_name && ` · ${s.class_name}-${s.section_name}`}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : <Empty title={t("fees.noneFound")} />}
          </Load>
        )}
      </section>
      <section className="grid min-w-0 gap-3">
        <h2 className="text-xl font-bold">{t("fees.today")}</h2>
        <Load q={day}>
          {(d) => d && d.rows.length ? (
            <>
              <p className="font-semibold">{t("fees.todayTotal", { n: number(d.total), sum: rupees(d.taken) })}</p>
              <DataTable columns={columns} rows={d.rows} id={(p) => p.id} stale={day.isPlaceholderData} />
              <Pager page={page} total={d.total} onPage={setPage} />
            </>
          ) : <Box><Empty title={t("fees.nothingToday")} /></Box>}
        </Load>
      </section>
    </>
  );
}

// ── One student ─────────────────────────────────────────────────────────────

export function ToPayBox({ pay, name }: { pay: ToPay; name: string }) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-2 rounded-xl bg-black p-5 text-white">
      <p>{t("fees.toPayOf", { name })}</p>
      <p className="text-3xl font-bold tabular-nums">{rupees(pay.now)}</p>
      {pay.last_day && <p>{t(pay.late ? "fees.wasDue" : "fees.dueBy", { date: dayText(pay.last_day) })}</p>}
      {pay.late_fee > 0 && <p>{t("fees.lateIn", { fee: rupees(pay.late_fee) })}</p>}
      {pay.next_on && pay.next_amount != null && <p className="text-white/80">{t("fees.next", { amount: rupees(pay.next_amount), date: dayText(pay.next_on) })}</p>}
    </div>
  );
}

function StudentFeesPage({ off }: { off: boolean }) {
  const { t } = useTranslation();
  const me = useMe();
  const reload = useReload();
  const navigate = useNavigate();
  const period = usePeriod();
  const id = Number(useParams().id) || 0;
  const [ask, setAsk] = useState<Ask | null>(null);
  const q = useQuery({ queryKey: ["admin", "fees", "student", id], queryFn: () => get(school.GET("/api/v1/students/{id}/fees", { params: { path: { id } } })) });
  const heads = useQuery({ queryKey: ["admin", "fees", "heads"], queryFn: () => get(school.GET("/api/v1/fee-heads")) });
  const collects = !off && may(me, "COLLECT_FEES");
  const manages = !off && may(me, "MANAGE_FEES");
  const headName = (head?: number | null) => {
    const h = heads.data?.find((x) => x.id === head);
    return h ? localName(h) : t("fees.allHeads");
  };

  const askPay = (s: Schema["StudentFees"]) => {
    // One key for this form, however often it is sent: a lost answer must not record it twice
    const idempotency_key = paymentKey();
    setAsk({
      title: t("fees.takeTitle", { name: localName(s) }), text: t("fees.takeText"), yes: t("fees.takeYes"),
      fields: <PayFields max={s.to_pay.all} now={s.to_pay.now} />,
      run: async (f) => {
        const mode = f.get("mode") as Schema["PaymentMode"];
        const receipt = await get(school.POST("/api/v1/fee-payments", {
          body: {
            student_id: s.student_id, amount: Number(f.get("amount")), mode, idempotency_key,
            paid_on: (f.get("paid_on") as string) || null, reference: (f.get("reference") as string) || null, note: (f.get("note") as string) || null,
          },
        }));
        reload();
        navigate(`/admin/fees/receipts/${receipt.id}`);
        return receipt;
      },
      said: t("fees.taken"),
    });
  };
  const askRemind = (s: Schema["StudentFees"]) => setAsk({
    title: t("fees.remindOne", { name: localName(s) }), text: t("fees.remindOneText"), yes: t("fees.remindYes"),
    run: async () => {
      const r = await get(school.POST("/api/v1/fee-reminders", { body: { student_ids: [s.student_id] } }));
      reload();
      if (!r.parents) throw new Error(t(r.already ? "fees.alreadyReminded" : "fees.nobodyToRemind"));
      return r;
    },
    said: t("fees.reminded"),
  });
  const askConcession = (s: Schema["StudentFees"]) => setAsk({
    title: t("fees.concessionTitle", { name: localName(s) }), text: t("fees.concessionText"), yes: t("fees.concessionYes"),
    fields: <ConcessionFields heads={heads.data ?? []} />,
    run: (f) => get(school.POST("/api/v1/students/{id}/concessions", {
      params: { path: { id: s.student_id } },
      body: { kind: f.get("kind") as Schema["ConcessionType"], value: Number(f.get("value")), reason: f.get("reason") as string, fee_head_id: Number(f.get("head")) || null, from_date: (f.get("from") as string) || null },
    })).finally(() => void reload()),
  });
  const askEnd = (c: Schema["ConcessionRow"]) => setAsk({
    title: t("fees.endConcession"), text: t("fees.endConcessionText"), yes: t("fees.endConcession"),
    fields: <Field label={t("fees.lastDayOfIt")} name="to" type="date" required defaultValue={indiaToday()} />,
    run: (f) => get(school.POST("/api/v1/concessions/{id}/end", { params: { path: { id: c.id } }, body: { to_date: f.get("to") as string } })).finally(() => void reload()),
  });
  const askReverse = (p: Schema["PaymentRow"]) => setAsk({
    title: t("fees.reverseTitle", { no: p.receipt_no ?? "" }), text: t("fees.reverseText", { amount: rupees(p.amount) }), yes: t("fees.reverseYes"), danger: true,
    fields: <AreaField label={t("fees.reason")} name="reason" required maxLength={300} />,
    run: (f) => get(school.POST("/api/v1/fee-payments/{id}/reverse", { params: { path: { id: p.id } }, body: { reason: f.get("reason") as string } })).finally(() => void reload()),
    said: t("fees.reversed"),
  });

  const dueColumns: Columns<Due> = [
    { id: "head", header: t("fees.head"), cell: ({ row: { original: d } }) => <span className="font-semibold">{localName({ name: d.head, name_hi: d.head_hi })}<span className="block text-sm font-normal text-muted-foreground">{period(d)}</span></span> },
    { id: "day", header: t("fees.lastDay"), cell: ({ row: { original: d } }) => <span className="flex flex-wrap items-center gap-2 tabular-nums">{dayText(d.last_day)}{d.late && <LateBadge />}</span> },
    { id: "amount", header: t("fees.amount"), cell: ({ row: { original: d } }) => <span className="tabular-nums">{rupees(d.amount)}{d.concession > 0 && <span className="block text-sm text-muted-foreground">{t("fees.less", { amount: rupees(d.concession) })}</span>}</span> },
    { id: "late", header: t("fees.lateFee"), cell: ({ row: { original: d } }) => <span className="tabular-nums">{d.late_fee > 0 ? rupees(d.late_fee) : "-"}</span> },
    { id: "paid", header: t("fees.paid"), cell: ({ row: { original: d } }) => <span className="tabular-nums">{rupees(d.paid)}</span> },
    { id: "left", header: t("fees.toPay"), cell: ({ row: { original: d } }) => <b className="tabular-nums">{rupees(d.to_pay)}</b> },
  ];
  const payColumns: Columns<Schema["PaymentRow"]> = [
    { id: "day", header: t("fees.paidOn"), cell: ({ row: { original: p } }) => <span className="tabular-nums">{dayText(p.paid_on)}</span> },
    {
      id: "receipt", header: t("fees.receipt"),
      cell: ({ row: { original: p } }) => p.receipt_id ? <Link to={`/admin/fees/receipts/${p.receipt_id}`} className="font-semibold text-primary underline underline-offset-4 tabular-nums">{p.receipt_no}</Link> : p.kind === "REVERSAL" ? t("fees.reversal") : "-",
    },
    { id: "amount", header: t("fees.amount"), cell: ({ row: { original: p } }) => <b className="tabular-nums">{rupees(p.amount)}</b> },
    { id: "mode", header: t("fees.mode"), cell: ({ row: { original: p } }) => <>{t(`fees.modes.${p.mode}`)}{p.reference && <span className="block text-sm text-muted-foreground">{p.reference}</span>}</> },
    {
      id: "do", header: "",
      cell: ({ row: { original: p } }) => p.cancelled ? <Badge variant="outline" className="h-7 px-3 text-sm">{t("fees.cancelled")}</Badge>
        : manages && p.kind === "PAYMENT" ? <Button variant="outline" className="h-11" onClick={() => askReverse(p)}><Undo2 aria-hidden /> {t("fees.reverse")}</Button> : null,
    },
  ];
  return (
    <>
      <Load q={q}>
        {(s) => (
          <>
            <Heading title={localName(s)} text={[s.admission_no, s.section_name].filter(Boolean).join(" · ")}>
              <div className="flex flex-wrap gap-2">
                {collects && s.to_pay.all > 0 && <Button className="h-11" onClick={() => askPay(s)}><HandCoins aria-hidden /> {t("fees.take")}</Button>}
                {collects && s.to_pay.now > 0 && <Button variant="outline" className="h-11" onClick={() => askRemind(s)}><BellRing aria-hidden /> {t("fees.remind")}</Button>}
                {manages && <Button variant="outline" className="h-11" onClick={() => askConcession(s)}>{t("fees.concession")}</Button>}
              </div>
            </Heading>
            <ToPayBox pay={s.to_pay} name={localName(s)} />
            <section className="grid min-w-0 gap-3">
              <h2 className="text-xl font-bold">{t("fees.dues")}</h2>
              {s.dues.length ? <DataTable columns={dueColumns} rows={s.dues} id={(d) => d.id} stale={false} /> : <Box><Empty title={t("fees.noDues")} text={t("fees.noDuesText")} /></Box>}
            </section>
            <section className="grid min-w-0 gap-3">
              <h2 className="text-xl font-bold">{t("fees.payments")}</h2>
              {s.payments.length ? <DataTable columns={payColumns} rows={s.payments} id={(p) => p.id} stale={false} /> : <Box><Empty title={t("fees.noPayments")} /></Box>}
            </section>
            {s.concessions.length > 0 && (
              <section className="grid min-w-0 gap-3">
                <h2 className="text-xl font-bold">{t("fees.concessions")}</h2>
                <ul className="grid gap-2">
                  {s.concessions.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
                      <div className="min-w-0">
                        <p className="font-semibold">{c.kind === "PERCENT" ? `${number(c.value)}%` : rupees(c.value)} · {headName(c.fee_head_id)}</p>
                        <p className="text-muted-foreground break-words">{c.reason} · {t(c.to_date ? "fees.fromTo" : "fees.from", { from: dayText(c.from_date), to: c.to_date ? dayText(c.to_date) : "" })}</p>
                      </div>
                      {manages && !c.to_date && <Button variant="outline" className="h-11" onClick={() => askEnd(c)}>{t("fees.endConcession")}</Button>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </Load>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

const MODES = ["CASH", "CHEQUE", "UPI", "BANK"] as const;

function PayFields({ max, now }: { max: number; now: number }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<string>("CASH");
  // In India
  const [today] = useState(() => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10));
  return (
    <>
      <Field label={t("fees.amount")} name="amount" type="number" inputMode="decimal" min={0.01} step={0.01} max={max} required defaultValue={now > 0 ? now : undefined}
        help={t("fees.amountHelp", { all: rupees(max) })} />
      <SelectField label={t("fees.mode")} name="mode" value={mode} onChange={(e) => setMode(e.target.value)}>
        {MODES.map((m) => <NativeSelectOption key={m} value={m}>{t(`fees.modes.${m}`)}</NativeSelectOption>)}
      </SelectField>
      {mode !== "CASH" && <Field label={t(mode === "CHEQUE" ? "fees.chequeNo" : "fees.utr")} name="reference" required maxLength={100} />}
      <Field label={t("fees.paidOn")} name="paid_on" type="date" max={today} defaultValue={today} />
      <Field label={t("fees.note")} name="note" maxLength={300} />
    </>
  );
}

function ConcessionFields({ heads }: { heads: Schema["FeeHead"][] }) {
  const { t } = useTranslation();
  return (
    <>
      <SelectField label={t("fees.head")} name="head" defaultValue="">
        <NativeSelectOption value="">{t("fees.allHeads")}</NativeSelectOption>
        {heads.map((h) => <NativeSelectOption key={h.id} value={h.id}>{localName(h)}</NativeSelectOption>)}
      </SelectField>
      <SelectField label={t("fees.concessionKind")} name="kind" defaultValue="PERCENT">
        <NativeSelectOption value="PERCENT">{t("fees.percent")}</NativeSelectOption>
        <NativeSelectOption value="FLAT">{t("fees.flat")}</NativeSelectOption>
      </SelectField>
      <Field label={t("fees.value")} name="value" type="number" inputMode="decimal" min={0.01} step={0.01} required />
      <Field label={t("fees.reason")} name="reason" required maxLength={200} help={t("fees.reasonHelp")} />
      <Field label={t("fees.fromDay")} name="from" type="date" help={t("fees.fromDayHelp")} />
    </>
  );
}

