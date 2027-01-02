import { dayText, monthText, rupees } from "@vidya/shared";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { get, school, type Schema } from "@/api";
import { DataTable, Heading, type Columns } from "@/common/DataTable";
import { Empty, Load } from "@/common/states";
import { number } from "@/i18n";
import { BillPdf } from "@/common/BillPdf";
import { BillState } from "@/common/BillState";

type Bill = Schema["Bill"];

/** What Vidya bills this school each month. Only to look at: the app takes no payment. */
export function VidyaBillPage() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["admin", "vidya-bills"], queryFn: () => get(school.GET("/api/v1/vidya-bills")) });
  const columns: Columns<Bill> = [
    { id: "month", header: t("vidyaBill.month"), cell: ({ row }) => <b>{monthText(row.original.month.slice(0, 7))}</b> },
    { id: "no", header: t("vidyaBill.no"), cell: ({ row }) => <span className="tabular-nums">{row.original.invoice_no}</span> },
    { id: "students", header: t("vidyaBill.students"), cell: ({ row }) => <span className="tabular-nums">{number(row.original.students)}</span> },
    { id: "price", header: t("vidyaBill.price"), cell: ({ row }) => <span className="tabular-nums">{rupees(row.original.price_per_student)}</span> },
    {
      id: "total",
      header: t("vidyaBill.total"),
      cell: ({ row: { original: b } }) => (
        <span className="tabular-nums">
          <b className="block">{rupees(b.total)}</b>
          {b.tax_amount > 0 && <span className="text-sm text-muted-foreground">{t("billing.tax", { percent: number(b.tax_percent) })}</span>}
        </span>
      ),
    },
    {
      id: "state",
      header: t("vidyaBill.state"),
      cell: ({ row: { original: b } }) => (
        <span className="grid justify-items-start gap-1">
          <BillState bill={b} />
          {b.state === "PAID" && b.paid_on && b.paid_by_mode && (
            <span className="text-sm text-muted-foreground">{t("billing.paidHow", { day: dayText(b.paid_on), mode: t(`fees.modes.${b.paid_by_mode}`) })}</span>
          )}
        </span>
      ),
    },
    {
      id: "pdf",
      header: "",
      cell: ({ row: { original: b } }) => (
        <BillPdf no={b.invoice_no} load={(lang) => {
          const call = school.GET("/api/v1/vidya-bills/{id}/pdf", { params: { path: { id: b.id }, query: { lang } }, parseAs: "blob" });
          return get(call as Promise<{ data?: Blob; error?: unknown; response: Response }>);
        }} />
      ),
    },
  ];
  return (
    <>
      <Heading title={t("vidyaBill.title")} text={t("vidyaBill.text")} />
      <Load q={q}>
        {(bills) => bills.length
          ? <DataTable columns={columns} rows={bills} id={(b) => b.id} />
          : <div className="rounded-xl border"><Empty title={t("vidyaBill.none")} text={t("vidyaBill.noneText")} /></div>}
      </Load>
    </>
  );
}
