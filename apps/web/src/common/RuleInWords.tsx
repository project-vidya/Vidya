import { rupees } from "@vidya/shared";
import { useTranslation } from "react-i18next";
import type { Schema } from "@/api";
import { number } from "@/i18n";

export type Unit = "rupees" | "percent" | "number";
/** The numbers of each kind that stand alone, and how they are read. The tax also has its steps. */
export const RULE_FIELDS: Record<Schema["RuleKind"], [name: string, unit: Unit][]> = {
  WAGE: [["max_excluded", "percent"]],
  PF: [["ceiling", "rupees"], ["employee", "percent"], ["employer", "percent"], ["pension", "percent"], ["insurance", "percent"], ["admin", "percent"], ["admin_min", "rupees"]],
  ESI: [["ceiling", "rupees"], ["employee", "percent"], ["employer", "percent"], ["free_up_to_daily", "rupees"]],
  TAX: [["standard", "rupees"], ["rebate_up_to", "rupees"], ["rebate_max", "rupees"], ["cess", "percent"]],
  GRATUITY: [["days", "number"], ["month_days", "number"], ["years", "number"], ["max", "rupees"]],
  CUTS: [["max", "percent"]],
};
const said = (n: number, unit: Unit) => (unit === "rupees" ? rupees(n) : unit === "percent" ? `${number(n)}%` : number(n));

export const isTax = (v: Schema["RuleValue"]): v is Schema["TaxRules"] => "slabs" in v;
export const numberIn = (v: Schema["RuleValue"], name: string) => (v as Record<string, number>)[name] ?? 0;

/** A rate of the law, every number with its name. */
export function InWords({ of: { kind, value } }: { of: Pick<Schema["UsedRule"], "kind" | "value"> }) {
  const { t } = useTranslation();
  return (
    <>
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        {RULE_FIELDS[kind].map(([name, unit]) => <div key={name} className="min-w-0"><dt className="text-sm text-muted-foreground">{t(`payRules.field.${kind}.${name}`)}</dt><dd className="font-semibold tabular-nums">{said(numberIn(value, name), unit)}</dd></div>)}
      </dl>
      {isTax(value) && (
        <div className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
          <div>
            <h3 className="text-sm text-muted-foreground">{t("payRules.slabs")}</h3>
            <ul className="tabular-nums">
              {value.slabs.map((x, i) => <li key={i} className="flex justify-between gap-4 py-0.5"><span>{x.up_to == null ? t("payRules.above", { amount: rupees(value.slabs[i - 1]?.up_to ?? 0) }) : t("payRules.upTo", { amount: rupees(x.up_to) })}</span><b className="font-semibold">{number(x.percent)}%</b></li>)}
            </ul>
          </div>
          {value.surcharge.length > 0 && (
            <div>
              <h3 className="text-sm text-muted-foreground">{t("payRules.surcharge")}</h3>
              <ul className="tabular-nums">{value.surcharge.map((x) => <li key={x.above} className="flex justify-between gap-4 py-0.5"><span>{t("payRules.above", { amount: rupees(x.above) })}</span><b className="font-semibold">{number(x.percent)}%</b></li>)}</ul>
            </div>
          )}
        </div>
      )}
    </>
  );
}
