import { addMonths, isLost, monthsBetween, monthText, partsLeft, rupees } from "@vidya/shared";
import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, type To } from "react-router";
import { ArrowLeft } from "lucide-react";
import { Failure, type Schema } from "@/api";
import { Choice, Field, SelectField } from "@/common/fields";
import { buttonVariants } from "@/components/ui/button";
import { NativeSelectOptGroup, NativeSelectOption } from "@/components/ui/native-select";
import { number } from "@/i18n";
import { cn } from "@/lib/utils";

// What the pages of payroll share. Texts that the app needs too are in `pay`, the others in `payrollPanel`.

/** The server takes no more in one line */
const AMOUNT_MAX = 10_000_000;
export const EXTRA_NAME_MAX = 60;

/** Rupees and paise, typed. `zero`: nothing is an answer too. */
export function AmountField({ zero, ...field }: { zero?: boolean } & ComponentProps<typeof Field>) {
  return (
    <Field
      type="number" inputMode="decimal" min={zero ? 0 : 0.01} max={AMOUNT_MAX} step={0.01} autoComplete="off"
      // Turning the wheel over a field that is being typed in would change the amount without a sound
      onWheel={(e) => e.currentTarget.blur()}
      {...field}
    />
  );
}

/** Not `type="month"`: Firefox and Safari show only a line of text for it. */
export function MonthField({ first, last, ...select }: { first: string; last: string } & ComponentProps<typeof SelectField>) {
  return (
    <SelectField {...select}>
      {monthsBetween(first, last).map((m) => <NativeSelectOption key={m} value={m}>{monthText(m)}</NativeSelectOption>)}
    </SelectField>
  );
}
/** So far ahead a month can be chosen */
export const yearAhead = (month: string) => addMonths(month, 12);

/** For what a second try would add twice. Without an answer nobody knows whether it was saved, and the message says to look first. */
export async function once<T>(send: Promise<T>): Promise<T> {
  try {
    return await send;
  } catch (e) {
    throw isLost(e) ? new Failure("maybe_added") : e;
  }
}

const ADDS = ["BONUS", "OVERTIME", "ENCASHMENT", "ARREARS", "NOTICE_ADD", "GRATUITY", "OTHER_ADD"] as const satisfies readonly Schema["ExtraKind"][];
const CUTS = ["OTHER_CUT", "NOTICE_CUT"] as const satisfies readonly Schema["ExtraKind"][];

/** What it is, and the name of the line on the payslip: `kind` and `name` of the form. */
export function ExtraFields({ first = "BONUS", name = null }: { first?: Schema["ExtraKind"]; name?: string | null }) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<Schema["ExtraKind"]>(first);
  /** Empty: as the kind is called */
  const [typed, setTyped] = useState(name);
  const option = (x: Schema["ExtraKind"]) => <NativeSelectOption key={x} value={x}>{t(`pay.kind.${x}`)}</NativeSelectOption>;
  return (
    <>
      <SelectField label={t("payrollPanel.what")} name="kind" value={kind} onChange={(e) => setKind(e.target.value as Schema["ExtraKind"])}>
        <NativeSelectOptGroup label={t("payrollPanel.adds")}>{ADDS.map(option)}</NativeSelectOptGroup>
        <NativeSelectOptGroup label={t("payrollPanel.takes")}>{CUTS.map(option)}</NativeSelectOptGroup>
      </SelectField>
      <Field
        label={t("payrollPanel.lineName")} help={t("payrollPanel.lineNameHelp")} name="name" maxLength={EXTRA_NAME_MAX} autoComplete="off" required
        value={typed ?? t(`pay.kind.${kind}`)} onChange={(e) => setTyped(e.target.value)}
      />
    </>
  );
}
export const extraOf = (f: FormData) => ({ kind: f.get("kind") as Schema["ExtraKind"], name: (f.get("name") as string).trim() });

/** Two or three answers beside each other. */
export function Choices<T extends string>({ label, value, options, disabled, onChange }: { label: string; value: T; options: [value: T, text: ReactNode][]; disabled?: boolean; onChange: (value: T) => void }) {
  const name = useId();
  return (
    <fieldset className="min-w-0" disabled={disabled}>
      <legend className="mb-1.5 text-[15px] font-semibold">{label}</legend>
      <div className="grid gap-2 sm:grid-flow-col sm:auto-cols-fr">
        {options.map(([x, text]) => <Choice key={x} name={name} checked={x === value} onChange={() => onChange(x)}>{text}</Choice>)}
      </div>
    </fieldset>
  );
}

/** "about 3 more months" */
export function usePartsLeft() {
  const { t } = useTranslation();
  return (left: number, monthly: number) => t("payrollPanel.partsLeft", { n: number(partsLeft(left, monthly)) });
}

/** A sum behind its name, and under the name where it comes from. */
export function Line({ name, from, amount, strong, minus }: { name: ReactNode; from?: ReactNode; amount: number; strong?: boolean; minus?: boolean }) {
  return (
    <li className={cn("flex items-baseline justify-between gap-4 py-2.5", strong && "text-base font-bold")}>
      <span className="min-w-0 break-words">{name}{from && <span className="block text-sm font-normal text-muted-foreground">{from}</span>}</span>
      <span className="shrink-0 tabular-nums">{minus && amount > 0 ? `−${rupees(amount)}` : rupees(amount)}</span>
    </li>
  );
}

type LeftOut = Schema["LeftOut"];
/** Days of approved months that nothing pays by itself. Each leads to the person, where they can be settled. */
export function LeftOutList({ of }: { of: LeftOut[] }) {
  const { t } = useTranslation();
  return (
    <ul className="grid gap-1">
      {of.map((x) => (
        <li key={`${x.user_id} ${x.month}`} className="min-w-0 break-words tabular-nums">
          <Link className="inline-flex min-h-9 items-center text-left font-semibold underline underline-offset-4 hover:text-primary" to={`/admin/payroll/people/${x.user_id}`}>{x.name}</Link>
          , {t("payrollPanel.leftOutMonth", { month: monthText(x.month), n: number(x.days) })}
        </li>
      ))}
    </ul>
  );
}

export function BackTo({ to, children }: { to: To; children: ReactNode }) {
  return <Link to={to} className={buttonVariants({ variant: "outline", className: "h-11 justify-self-start" })}><ArrowLeft aria-hidden /> {children}</Link>;
}
