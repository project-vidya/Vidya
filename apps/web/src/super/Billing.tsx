import { dayText, monthText, rupees } from "@vidya/shared";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, CircleX, FilePlus2, RotateCcw, Send } from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { get, owner, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { BillPdf } from "@/common/BillPdf";
import { BillState } from "@/common/BillState";
import { DataTable, Heading, PAGE_SIZE, Pager, SearchBox, type Columns } from "@/common/DataTable";
import { AreaField, Field, SelectField } from "@/common/fields";
import { Note, today } from "@/common/modules";
import { Empty, Load } from "@/common/states";
import { Button } from "@/components/ui/button";
import { NativeSelectOption } from "@/components/ui/native-select";
import { number } from "@/i18n";

type Row = Schema["BillingMonth"]["schools"]["rows"][number];
type Bill = Schema["Bill"];
const MODES = ["CASH", "CHEQUE", "UPI", "BANK"] as const;

/** DD/MM/YYYY in India */
const dayOf = (at: string) => new Date(at).toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata" });

/** Vidya's own bills to the schools: made once a month, sent in the app, marked paid by hand. */
export function BillingPage() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [month, setMonth] = useState(today().slice(0, 7));
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [ask, setAsk] = useState<Ask | null>(null);
  // What the last "Make bills" did
  const [made, setMade] = useState<string | null>(null);
  const query = { month: `${month}-01`, page, size: PAGE_SIZE, search: search || undefined };
  const q = useQuery({
    queryKey: ["super", "billing", query],
    queryFn: () => get(owner.GET("/api/v1/super/billing", { params: { query } })),
    placeholderData: keepPreviousData,
  });
  const onSearch = useCallback((s: string) => { setSearch(s); setPage(1); }, []);
  const again = () => void client.invalidateQueries({ queryKey: ["super", "billing"] });
  const name = monthText(month);
  const make = () => setAsk({
    title: t("billing.makeTitle", { month: name }),
    text: t("billing.makeText", { month: name }),
    yes: t("billing.make", { month: name }),
    run: async () => {
      const r = await get(owner.POST("/api/v1/super/billing/bills", { body: { month: `${month}-01` } }));
      setMade(t("billing.made", { made: number(r.made), already: number(r.already), none: number(r.without_students), cancelled: number(r.cancelled) }));
    },
    said: t("billing.madeDone"),
    done: again,
  });
  const send = (r: Row, bill: Bill) => setAsk({
    title: t("billing.sendTitle", { name: r.name }),
    text: t("billing.sendText", { month: monthText(bill.month.slice(0, 7)) }),
    yes: t("billing.send"),
    run: () => get(owner.POST("/api/v1/super/billing/bills/{id}/send", { params: { path: { id: bill.id } } })),
    said: t("billing.sent"),
    done: again,
  });
  const paid = (r: Row, bill: Bill) => setAsk({
    title: t("billing.paidTitle", { name: r.name, total: rupees(bill.total) }),
    text: t("billing.paidText"),
    yes: t("billing.markPaid"),
    fields: (
      <>
        <Field label={t("billing.paidOn")} name="paid_on" type="date" max={today()} defaultValue={today()} required />
        <SelectField label={t("billing.mode")} name="mode" defaultValue="BANK">
          {MODES.map((m) => <NativeSelectOption key={m} value={m}>{t(`fees.modes.${m}`)}</NativeSelectOption>)}
        </SelectField>
        <Field label={t("billing.reference")} help={t("billing.referenceHelp")} name="reference" maxLength={80} autoComplete="off" />
      </>
    ),
    run: (f) => {
      const text = (k: string) => String(f.get(k) ?? "").trim();
      const body = { paid_on: text("paid_on"), mode: text("mode") as (typeof MODES)[number], reference: text("reference") || undefined };
      return get(owner.PUT("/api/v1/super/billing/bills/{id}/paid", { params: { path: { id: bill.id } }, body }));
    },
    said: t("billing.paidSaved"),
    done: again,
  });
  const cancel = (r: Row, bill: Bill) => setAsk({
    title: t("billing.cancelTitle", { no: bill.invoice_no, name: r.name }),
    text: t("billing.cancelText"),
    yes: t("billing.cancel"),
    danger: true,
    fields: (
      <>
        <AreaField label={t("billing.cancelReason")} help={t("billing.cancelReasonHelp")} name="reason" minLength={3} maxLength={200} required />
        <label className="flex min-h-11 items-start gap-3 font-semibold">
          <input type="checkbox" name="new_bill" className="mt-0.5 size-5 shrink-0 accent-primary" defaultChecked /> {t("billing.newBill")}
        </label>
      </>
    ),
    run: (f) => {
      const body = { reason: String(f.get("reason") ?? "").trim(), new_bill: f.get("new_bill") === "on" };
      return get(owner.PUT("/api/v1/super/billing/bills/{id}/cancel", { params: { path: { id: bill.id } }, body }));
    },
    said: t("billing.cancelled"),
    done: again,
  });
  // A month whose bill was cancelled without a new one
  const billAgain = (r: Row, bill: Bill) => setAsk({
    title: t("billing.billAgainTitle", { month: monthText(bill.month.slice(0, 7)), name: r.name }),
    text: t("billing.billAgainText"),
    yes: t("billing.billAgain"),
    run: () => get(owner.PUT("/api/v1/super/billing/bills/{id}/cancel", {
      params: { path: { id: bill.id } }, body: { reason: bill.cancel_reason ?? "", new_bill: true },
    })),
    said: t("billing.madeDone"),
    done: again,
  });
  const pdf = (bill: Bill) => (lang: "en" | "hi") => {
    const call = owner.GET("/api/v1/super/billing/bills/{id}/pdf", { params: { path: { id: bill.id }, query: { lang } }, parseAs: "blob" });
    return get(call as Promise<{ data?: Blob; error?: unknown; response: Response }>);
  };
  const price = (row: Row, useDefault = false) => setAsk({
    title: t(useDefault ? "billing.resetPrice" : "billing.changePrice", { name: row.name }),
    text: t("billing.priceHelp"),
    fields: useDefault ? undefined : <Field label={t("billing.monthlyPrice")} name="price" type="number" inputMode="decimal" min={0} max={9999999999.99} step="0.01" defaultValue={row.price ?? q.data?.price ?? 20} required />,
    run: (form) => get(owner.PUT("/api/v1/super/billing/schools/{id}/price", {
      params: { path: { id: row.school_id } }, body: { price: useDefault ? null : Number(form.get("price")) },
    })),
    said: t("app.saved"),
    done: again,
  });
  const columns: Columns<Row> = [
    { id: "name", header: t("billing.school"), cell: ({ row: { original: r } }) => <span><b className="block">{r.name}</b><span className="text-muted-foreground">{r.code}</span></span> },
    { id: "plan", header: t("billing.plan"), cell: ({ row }) => row.original.plan },
    {
      id: "price",
      header: t("billing.monthlyPrice"),
      cell: ({ row: { original } }) => original.subscription && (
        <span className="grid justify-items-start gap-1">
          <span className="tabular-nums">{rupees(original.price ?? q.data?.price ?? 20)}</span>
          <Button variant="outline" onClick={() => price(original)}>{t("app.change")}</Button>
          {original.price != null && <Button variant="link" onClick={() => price(original, true)}>{t("billing.useDefault")}</Button>}
        </span>
      ),
    },
    {
      id: "students",
      header: t("billing.students"),
      cell: ({ row: { original: r } }) => (
        <span className="tabular-nums">
          {number(r.bill ? r.bill.students : r.students_now)}
          <span className="block text-sm text-muted-foreground">{t(r.bill ? "billing.studentsOnFirst" : "billing.studentsNow")}</span>
        </span>
      ),
    },
    {
      id: "amount",
      header: t("billing.amount"),
      cell: ({ row: { original: r } }) => r.bill && (
        <span className="tabular-nums">
          <b className="block">{rupees(r.bill.total)}</b>
          <span className="text-sm text-muted-foreground">{t("billing.perStudent", { price: rupees(r.bill.price_per_student) })}</span>
        </span>
      ),
    },
    {
      id: "state",
      header: t("billing.state"),
      cell: ({ row: { original: r } }) => {
        if (r.bill) return (
          <span className="grid justify-items-start gap-1">
            <BillState bill={r.bill} />
            {r.bill.state === "CANCELLED" && r.bill.cancelled_at
              ? <span className="text-sm break-words text-muted-foreground">{t("billing.cancelledWhy", { day: dayOf(r.bill.cancelled_at), reason: r.bill.cancel_reason ?? "" })}</span>
              : r.bill.state === "PAID" && r.bill.paid_on && r.bill.paid_by_mode
                ? <span className="text-sm text-muted-foreground">{t("billing.paidHow", { day: dayText(r.bill.paid_on), mode: t(`fees.modes.${r.bill.paid_by_mode}`) })}</span>
                : r.bill.sent_at && <span className="text-sm text-muted-foreground">{t("billing.sentOn", { day: dayOf(r.bill.sent_at) })}</span>}
          </span>
        );
        const billed = r.status === "ACTIVE" && (r.subscription === "ACTIVE" || r.subscription === "GRACE");
        return <span className="text-muted-foreground">{t(billed ? "billing.noBill" : "billing.notBilled")}</span>;
      },
    },
    {
      id: "do",
      header: "",
      cell: ({ row: { original: r } }) => r.bill && (
        <div className="grid justify-items-start gap-2">
          {r.bill.state !== "PAID" && r.bill.state !== "CANCELLED" && (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => send(r, r.bill!)}><Send aria-hidden /> {t("billing.send")}<span className="sr-only">: {r.name}</span></Button>
              <Button variant="outline" onClick={() => paid(r, r.bill!)}><CircleCheck aria-hidden /> {t("billing.markPaid")}<span className="sr-only">: {r.name}</span></Button>
              <Button variant="outline" onClick={() => cancel(r, r.bill!)}><CircleX aria-hidden /> {t("billing.cancel")}<span className="sr-only">: {r.name}</span></Button>
            </div>
          )}
          {r.bill.state === "CANCELLED" && (
            <Button variant="outline" onClick={() => billAgain(r, r.bill!)}><RotateCcw aria-hidden /> {t("billing.billAgain")}<span className="sr-only">: {r.name}</span></Button>
          )}
          <BillPdf no={r.bill.invoice_no} load={pdf(r.bill)} />
        </div>
      ),
    },
  ];
  return (
    <>
      <Heading title={t("billing.title")} text={q.data ? t("billing.text", { price: rupees(q.data.price) }) : undefined}>
        <Button size="lg" onClick={make}><FilePlus2 aria-hidden /> {t("billing.make", { month: name })}</Button>
      </Heading>
      {made && <Note>{made}</Note>}
      <div className="flex flex-wrap items-end gap-4">
        <div className="w-48">
          <Field label={t("billing.month")} type="month" value={month} max={today().slice(0, 7)} required
            onChange={(e) => { if (e.target.value) { setMonth(e.target.value); setPage(1); setMade(null); } }} />
        </div>
        <div className="min-w-64 flex-1"><SearchBox label={t("billing.search")} onSearch={onSearch} /></div>
      </div>
      <Load q={q}>
        {(d) => (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <Stat label={t("billing.bills")} value={number(d.totals.bills)} />
              <Stat label={t("billing.total")} value={rupees(d.totals.total)} />
              <Stat label={t("billing.paid")} value={rupees(d.totals.paid)} />
              <Stat label={t("billing.open")} value={rupees(d.totals.open)} />
              <Stat label={t("billing.late")} value={number(d.totals.late)} />
            </div>
            {d.schools.rows.length ? (
              <>
                <DataTable columns={columns} rows={d.schools.rows} id={(r) => r.school_id} stale={q.isPlaceholderData} />
                <Pager page={page} total={d.schools.total} onPage={setPage} />
              </>
            ) : (
              <div className="rounded-xl border"><Empty title={t("billing.none")} text={search ? undefined : t("billing.noneText")} /></div>
            )}
          </>
        )}
      </Load>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1 rounded-xl border p-4">
      <p className="text-muted-foreground">{label}</p>
      <p className="text-2xl font-bold tabular-nums break-words">{value}</p>
    </div>
  );
}
