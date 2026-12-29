import { addMonths, dayText, monthText, rupees, taxYear } from "@vidya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { get, owner, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { Heading } from "@/common/DataTable";
import { Field, SelectField } from "@/common/fields";
import { Note, today } from "@/common/modules";
import { InWords, isTax, numberIn, RULE_FIELDS, type Unit } from "@/common/RuleInWords";
import { FormError, Load } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelectOption } from "@/components/ui/native-select";
import { number } from "@/i18n";

type Rule = Schema["PayrollRule"];
type Kind = Schema["RuleKind"];

const KINDS = ["PF", "ESI", "TAX", "WAGE", "CUTS", "GRATUITY"] as const satisfies readonly Kind[];
const SOURCE_MAX = 300;
/** More the server does not take */
const MOST: Record<Unit, number> = { rupees: 1_000_000_000, percent: 100, number: 366 };

/** The rates of the law with which payroll works, for every school. */
export function PayrollRulesPage() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const reload = () => client.invalidateQueries({ queryKey: ["super"], predicate: (x) => x.queryKey[1] !== "login" });
  const q = useQuery({ queryKey: ["super", "payroll-rules"], queryFn: () => get(owner.GET("/api/v1/super/payroll-rules")) });
  const [adding, setAdding] = useState<Rule | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const remove = (r: Rule) => setAsk({
    title: t("payRules.removeAsk", { kind: t(`pay.rule.${r.kind}`), month: monthText(r.from_month) }), text: t("payRules.removeText"), yes: t("payrollPanel.remove"), danger: true,
    run: () => get(owner.DELETE("/api/v1/super/payroll-rules/{id}", { params: { path: { id: r.id } } })).finally(() => void reload()),
  });
  return (
    <>
      <Heading title={t("nav.payrollRules")} text={t("payRules.text")} />
      <p className="max-w-prose rounded-xl bg-black p-5 text-white">{t("payRules.forAll")}</p>
      <Load q={q}>
        {(all) => (
          <>
            {KINDS.map((kind) => {
              // The newest first, as the server sends them
              const rules = all.filter((r) => r.kind === kind);
              return rules[0] && <KindCard key={kind} rules={rules} onAdd={() => setAdding(rules[0]!)} onRemove={remove} />;
            })}
          </>
        )}
      </Load>
      <Dialog open={!!adding} onOpenChange={(o) => !o && setAdding(null)} disablePointerDismissal>
        <DialogContent className="sm:max-w-2xl">{adding && <RuleForm newest={adding} onSaved={reload} onClose={() => setAdding(null)} />}</DialogContent>
      </Dialog>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

function KindCard({ rules, onAdd, onRemove }: { rules: Rule[]; onAdd: () => void; onRemove: (r: Rule) => void }) {
  const { t } = useTranslation();
  const { kind } = rules[0]!;
  const month = today().slice(0, 7);
  const now = rules.find((r) => r.from_month <= month);
  const ahead = rules.filter((r) => r.from_month > month);
  const before = rules.filter((r) => r !== now && !ahead.includes(r));
  const old = kind === "TAX" && !!now && `${now.from_month}-01` < taxYear(month);
  const version = (r: Rule, sign: ReactNode) => (
    <div key={r.id} className="grid min-w-0 gap-3 border-t pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="flex flex-wrap items-center gap-2 text-lg font-bold">{t("payrollPanel.fromMonth", { month: monthText(r.from_month) })} {sign}</p>
        {r.can_delete && <Button variant="outline" className="h-11" onClick={() => onRemove(r)}><Trash2 aria-hidden /> {t("payrollPanel.remove")}<span className="sr-only">: {monthText(r.from_month)}</span></Button>}
      </div>
      <InWords of={r} />
      <p className="text-sm break-words text-muted-foreground">{t("payrollPanel.source", { source: r.source })} <span className="block">{t("payRules.checkedOn", { day: dayText(r.checked_on) })}</span></p>
    </div>
  );
  return (
    <section className="grid min-w-0 gap-4 rounded-xl border p-4 md:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64"><h2 className="text-xl font-bold">{t(`pay.rule.${kind}`)}</h2><p className="max-w-prose text-muted-foreground">{t(`payRules.about.${kind}`)}</p></div>
        <Button variant="outline" className="h-11" onClick={onAdd}><Plus aria-hidden /> {t("payRules.add")}<span className="sr-only">: {t(`pay.rule.${kind}`)}</span></Button>
      </div>
      {old && <Note>{t("payRules.oldTax")}</Note>}
      {ahead.map((r) => version(r, <Badge variant="outline">{t("payrollPanel.begins")}</Badge>))}
      {now && version(now, <Badge className="bg-black">{t("payrollPanel.holds")}</Badge>)}
      {before.length > 0 && (
        <details className="min-w-0">
          <summary className="flex min-h-11 cursor-pointer items-center font-semibold">{t("payRules.earlier", { n: number(before.length) })}</summary>
          <div className="grid gap-4">{before.map((r) => version(r, null))}</div>
        </details>
      )}
    </section>
  );
}

// ── A new version ───────────────────────────────────────────────────────────

/** Two typed numbers of a step. `id`: a step that is taken out must not give its text to the next one */
type Step = { id: number; at: string; percent: string };
const steps = (all: { at?: number | null; percent: number }[]): Step[] => all.map((x, id) => ({ id, at: x.at == null ? "" : String(x.at), percent: String(x.percent) }));

/** Begins with the newest version, so only what is different has to be typed. */
function RuleForm({ newest, onSaved, onClose }: { newest: Rule; onSaved: () => Promise<unknown>; onClose: () => void }) {
  const { t } = useTranslation();
  const { kind, value } = newest;
  const thisMonth = today().slice(0, 7);
  const first = newest.from_month >= thisMonth ? addMonths(newest.from_month, 1) : thisMonth;
  const [typed, setTyped] = useState<Record<string, string>>(() => Object.fromEntries(RULE_FIELDS[kind].map(([name]) => [name, String(numberIn(value, name))])));
  const [slabs, setSlabs] = useState(() => steps(isTax(value) ? value.slabs.map((x) => ({ at: x.up_to, percent: x.percent })) : []));
  const [surcharge, setSurcharge] = useState(() => steps(isTax(value) ? value.surcharge.map((x) => ({ at: x.above, percent: x.percent })) : []));
  const m = useMutation({
    mutationFn: (f: FormData) => {
      const numbers = Object.fromEntries(RULE_FIELDS[kind].map(([name]) => [name, Number(typed[name])]));
      const tax = isTax(value) && {
        slabs: slabs.map((x, i) => ({ up_to: i === slabs.length - 1 ? null : Number(x.at), percent: Number(x.percent) })),
        surcharge: surcharge.map((x) => ({ above: Number(x.at), percent: Number(x.percent) })),
      };
      return get(owner.POST("/api/v1/super/payroll-rules", {
        // Its fields are those of the newest version, so the kind fits
        body: { kind, from_month: f.get("from_month") as string, value: { ...numbers, ...tax } as Schema["RuleValue"], source: (f.get("source") as string).trim(), checked_on: f.get("checked_on") as string },
      }));
    },
    onSuccess: () => { toast.success(t("app.saved")); onClose(); },
    onSettled: () => void onSaved(),
  });
  const field = (name: string, unit: Unit) => (
    <NumberField key={name} label={t(`payRules.field.${kind}.${name}`)} unit={unit} step={unit === "number" && name === "years" ? 1 : 0.01} value={typed[name]!} onChange={(x) => setTyped({ ...typed, [name]: x })} />
  );
  return (
    <form className="grid min-w-0 gap-4" onSubmit={(e) => { e.preventDefault(); m.mutate(new FormData(e.currentTarget)); }}>
      <DialogHeader>
        <DialogTitle className="pr-8 break-words">{t("payRules.addOf", { kind: t(`pay.rule.${kind}`) })}</DialogTitle>
        <DialogDescription>{t("payRules.addText")}</DialogDescription>
      </DialogHeader>
      <SelectField label={t("payRules.fromMonth")} name="from_month" defaultValue={first}>
        {Array.from({ length: 18 }, (_, i) => addMonths(first, i)).map((x) => <NativeSelectOption key={x} value={x}>{monthText(x)}</NativeSelectOption>)}
      </SelectField>
      <div className="grid gap-3 sm:grid-cols-2">{RULE_FIELDS[kind].map(([name, unit]) => field(name, unit))}</div>
      {isTax(value) && (
        <>
          <StepFields title={t("payRules.slabs")} text={t("payRules.slabsText")} at={t("payRules.upToField")} rows={slabs} openEnd onChange={setSlabs} />
          <StepFields title={t("payRules.surcharge")} text={t("payRules.surchargeText")} at={t("payRules.aboveField")} rows={surcharge} onChange={setSurcharge} />
        </>
      )}
      <Field label={t("payRules.sourceField")} help={t("payRules.sourceHelp")} name="source" maxLength={SOURCE_MAX} autoComplete="off" required />
      <Field label={t("payRules.checkedField")} name="checked_on" type="date" defaultValue={today()} max={today()} required />
      <Note>{t("payRules.forAll")}</Note>
      <FormError error={m.error} />
      <DialogFooter>
        <Button type="button" variant="outline" className="h-11" onClick={onClose}>{t("app.cancel")}</Button>
        <Button type="submit" className="h-11" disabled={m.isPending}>{m.isPending ? t("app.loading") : t("payRules.add")}</Button>
      </DialogFooter>
    </form>
  );
}

function NumberField({ label, unit, step = 0.01, value, onChange }: { label: string; unit: Unit; step?: number; value: string; onChange: (typed: string) => void }) {
  return (
    <Field
      label={unit === "number" ? label : `${label} (${unit === "rupees" ? "₹" : "%"})`} type="number" inputMode="decimal" min={0} max={MOST[unit]} step={step}
      value={value} onChange={(e) => onChange(e.target.value)} onWheel={(e) => e.currentTarget.blur()} autoComplete="off" required
    />
  );
}

/** Steps from low to high. `openEnd`: the last one has no end, so nothing is typed there. */
function StepFields({ title, text, at, rows, openEnd, onChange }: { title: string; text: string; at: string; rows: Step[]; openEnd?: boolean; onChange: (rows: Step[]) => void }) {
  const { t } = useTranslation();
  const change = (id: number, field: Partial<Step>) => onChange(rows.map((r) => (r.id === id ? { ...r, ...field } : r)));
  const fresh = { id: Math.max(-1, ...rows.map((r) => r.id)) + 1, at: "", percent: "" };
  // The one without an end stays the last one
  const add = () => onChange(openEnd ? [...rows.slice(0, -1), fresh, ...rows.slice(-1)] : [...rows, fresh]);
  return (
    <fieldset className="grid min-w-0 gap-3 rounded-lg border p-3">
      <legend className="px-1 font-semibold">{title}</legend>
      <p className="text-sm text-muted-foreground">{text}</p>
      {rows.map((r, i) => {
        const last = !!openEnd && i === rows.length - 1;
        return (
          <div key={r.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-3">
            {last ? <p className="pb-3 font-semibold break-words">{t("payRules.above", { amount: rupees(Number(rows[i - 1]?.at) || 0) })}</p>
              : <NumberField label={at} unit="rupees" value={r.at} onChange={(x) => change(r.id, { at: x })} />}
            <NumberField label={t("payRules.rate")} unit="percent" value={r.percent} onChange={(x) => change(r.id, { percent: x })} />
            <Button type="button" variant="outline" size="icon" className="size-11" disabled={last} aria-label={`${t("payrollPanel.remove")}: ${at} ${r.at}`} onClick={() => onChange(rows.filter((x) => x.id !== r.id))}><Trash2 aria-hidden /></Button>
          </div>
        );
      })}
      <Button type="button" variant="outline" className="h-11 justify-self-start" onClick={add}><Plus aria-hidden /> {t("payRules.addStep")}</Button>
    </fieldset>
  );
}
