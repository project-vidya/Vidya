import { dayText } from "@vidya/shared";
import { useTranslation } from "react-i18next";
import type { Schema } from "@/api";
import { Badge } from "@/components/ui/badge";

/** Paid, due, late with its day, or cancelled. */
export function BillState({ bill }: { bill: Schema["Bill"] }) {
  const { t } = useTranslation();
  if (bill.state === "PAID") return <Badge variant="success">{t("billing.PAID")}</Badge>;
  if (bill.state === "CANCELLED") return <Badge variant="outline">{t("billing.CANCELLED")}</Badge>;
  const late = bill.state === "LATE";
  const day = late ? addDay(bill.due_on) : bill.due_on;
  return <Badge variant={late ? "destructive" : "outline"}>{t(`billing.${bill.state}`, { day: dayText(day) })}</Badge>;
}

/** The day after, as the server writes days */
function addDay(iso: string) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
