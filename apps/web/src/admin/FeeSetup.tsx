import { rupees } from "@vidya/shared";
import { useQuery } from "@tanstack/react-query";
import { Pencil, Plus, Trash2, UsersRound } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import { get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { Heading } from "@/common/DataTable";
import { Field, SelectField } from "@/common/fields";
import { YearChoice } from "@/common/YearChoice";
import { Empty, Load } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelectOption } from "@/components/ui/native-select";
import { localName, number } from "@/i18n";
import { Box } from "./Attendance";
import { may, orNothing, useMe, useReload } from "./session";

// The set-up of fees: heads, the fee of each class in a year, who takes an optional fee, and "Make dues". Plan: docs/FEES.md

type ClassFee = Schema["ClassFee"];
const CYCLES = ["MONTHLY", "QUARTERLY", "HALF_YEARLY", "YEARLY", "ONE_TIME"] as const;
const FINES = ["NONE", "FLAT", "PER_DAY"] as const;

export function FeeSetupPage({ off }: { off: boolean }) {
  const { t } = useTranslation();
  const me = useMe();
  const reload = useReload();
  const manages = !off && may(me, "MANAGE_FEES");
  // The new school year opens its own fees with ?year=
  const [params] = useSearchParams();
  const [yearId, setYearId] = useState<number | undefined>(() => Number(params.get("year")) || undefined);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [takers, setTakers] = useState<ClassFee | null>(null);
  const years = useQuery({ queryKey: ["admin", "years"], queryFn: () => get(school.GET("/api/v1/years")) });
  const classes = useQuery({ queryKey: ["admin", "classes"], queryFn: () => get(school.GET("/api/v1/classes")) });
  const heads = useQuery({ queryKey: ["admin", "fees", "heads", off], queryFn: () => get(school.GET("/api/v1/fee-heads")).catch(orNothing<Schema["FeeHead"][]>(off, [])) });
  const fees = useQuery({
    queryKey: ["admin", "fees", "classes", yearId, off],
    queryFn: () => get(school.GET("/api/v1/fee-structures", { params: { query: { year_id: yearId } } })).catch(orNothing<Schema["ClassFees"] | null>(off, null)),
  });
  const today = new Date().toISOString().slice(0, 10);
  const choices = (years.data ?? []).map((y) => ({ id: y.id, name: y.name, current: y.is_current, closed: y.ends_on < today, starts: y.starts_on }));
  const shownYear = choices.find((y) => (yearId ? y.id === yearId : y.current));
  const current = choices.find((y) => y.current);
  const upcoming = !!shownYear && !!current && shownYear.starts > current.starts;
  const open = manages && !!shownYear && !shownYear.closed;
  const rosterOpen = open && !upcoming;

  const askHead = (h?: Schema["FeeHead"]) => setAsk({
    title: t(h ? "fees.changeHead" : "fees.addHead"), text: h ? undefined : t("fees.addHeadText"), yes: t("app.save"),
    fields: (
      <>
        <Field label={t("fees.headName")} name="name" required maxLength={80} defaultValue={h?.name} />
        <Field label={t("fees.headNameHi")} name="name_hi" maxLength={80} defaultValue={h?.name_hi ?? ""} />
        {h ? (
          <SelectField label={t("fees.headInUse")} name="active" defaultValue={h.is_active ? "1" : ""}>
            <NativeSelectOption value="1">{t("fees.headOn")}</NativeSelectOption>
            <NativeSelectOption value="">{t("fees.headOff")}</NativeSelectOption>
          </SelectField>
        ) : (
          <SelectField label={t("fees.whoPays")} name="optional" defaultValue="">
            <NativeSelectOption value="">{t("fees.everyStudent")}</NativeSelectOption>
            <NativeSelectOption value="1">{t("fees.onlyTicked")}</NativeSelectOption>
          </SelectField>
        )}
      </>
    ),
    run: (f) => {
      const name = f.get("name") as string;
      const name_hi = (f.get("name_hi") as string) || null;
      const done = h
        ? get(school.PUT("/api/v1/fee-heads/{id}", { params: { path: { id: h.id } }, body: { name, name_hi, is_active: !!f.get("active") } }))
        : get(school.POST("/api/v1/fee-heads", { body: { name, name_hi, is_optional: !!f.get("optional") } }));
      return done.finally(() => void reload());
    },
  });

  const askFee = (year: number, fee?: ClassFee) => setAsk({
    title: t(fee ? "fees.changeFee" : "fees.addFee"), text: t(fee?.dues ? "fees.feeHasDues" : "fees.addFeeText"), yes: t("app.save"),
    fields: <FeeFields fee={fee} classes={classes.data ?? []} heads={(heads.data ?? []).filter((h) => h.is_active)} />,
    run: (f) => {
      const cap = f.get("fine_cap") as string;
      return get(school.PUT("/api/v1/fee-structures", {
        body: {
          year_id: year, class_id: Number(f.get("class")), fee_head_id: Number(f.get("head")), cycle: f.get("cycle") as Schema["FeeCycle"],
          amount: Number(f.get("amount")), due_day: Number(f.get("due_day")), fine_type: f.get("fine_type") as Schema["FineType"],
          fine_amount: Number(f.get("fine_amount") || 0), fine_cap: cap ? Number(cap) : null, grace_days: Number(f.get("grace_days") || 0),
        },
      })).finally(() => void reload());
    },
  });
  const askRemove = (fee: ClassFee) => setAsk({
    title: t("fees.removeFee"), text: t("fees.removeFeeText", { head: localName({ name: fee.head, name_hi: fee.head_hi }), class: fee.class_name }), yes: t("fees.removeFee"), danger: true,
    run: () => get(school.DELETE("/api/v1/fee-structures/{id}", { params: { path: { id: fee.id } } })).finally(() => void reload()),
  });
  const askMake = (d: Schema["ClassFees"]) => setAsk({
    title: t("fees.makeDues"), text: t("fees.makeDuesText", { year: d.year }), yes: t("fees.makeDues"),
    run: async () => {
      const made = await get(school.POST("/api/v1/fee-dues", { body: { year_id: d.year_id } }));
      reload();
      return made;
    },
    said: t("fees.duesMade"),
  });

  return (
    <>
      <Heading title={t("fees.setupTitle")} text={t("fees.setupText")} />
      {choices.length > 1 && shownYear && <YearChoice years={choices} value={shownYear.id} onChange={setYearId} />}
      <section className="grid min-w-0 gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-xl font-bold">{t("fees.heads")}</h2>
          {manages && <Button variant="outline" className="h-11" onClick={() => askHead()}><Plus aria-hidden /> {t("fees.addHead")}</Button>}
        </div>
        <Load q={heads}>
          {(all) => all.length ? (
            <ul className="flex flex-wrap gap-2">
              {all.map((h) => (
                <li key={h.id} className="flex items-center gap-2 rounded-xl border py-1 pr-1 pl-4">
                  <span className="font-semibold">{localName(h)}</span>
                  {h.is_optional && <Badge variant="outline">{t("fees.optional")}</Badge>}
                  {!h.is_active && <Badge variant="outline">{t("fees.headOff")}</Badge>}
                  {manages && <Button variant="ghost" className="h-11" aria-label={t("fees.changeHeadOf", { name: localName(h) })} onClick={() => askHead(h)}><Pencil aria-hidden /></Button>}
                </li>
              ))}
            </ul>
          ) : <Box><Empty title={t("fees.noHeads")} text={manages ? t("fees.noHeadsText") : undefined} /></Box>}
        </Load>
      </section>
      <Load q={fees}>
        {(d) => d && (
          <section className="grid min-w-0 gap-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h2 className="text-xl font-bold">{t("fees.classFees", { year: d.year })}</h2>
              {open && (
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" className="h-11" disabled={!heads.data?.some((h) => h.is_active)} onClick={() => askFee(d.year_id)}><Plus aria-hidden /> {t("fees.addFee")}</Button>
                  {rosterOpen && <Button className="h-11" disabled={!d.dues_missing} onClick={() => askMake(d)}>{t("fees.makeDues")}</Button>}
                </div>
              )}
            </div>
            {open && d.fees.length > 0 && <p className="text-muted-foreground">{t(upcoming ? "fees.rosterAfterStart" : d.dues_missing ? "fees.duesMissing" : "fees.duesComplete")}</p>}
            {d.fees.length ? (
              <ul className="grid gap-2">
                {d.fees.map((f) => (
                  <li key={f.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
                    <div className="grid min-w-0 gap-1">
                      <p className="font-semibold break-words">{t("fees.feeLine", { class: f.class_name, head: localName({ name: f.head, name_hi: f.head_hi }) })}</p>
                      <p className="tabular-nums">{t("fees.feeAmount", { amount: rupees(f.amount), cycle: t(`fees.cycle.${f.cycle}`), day: f.due_day })}</p>
                      <p className="text-sm text-muted-foreground">
                        {f.fine_type === "NONE" ? t("fees.noLateFee") : t(f.fine_type === "FLAT" ? "fees.lateFlat" : "fees.latePerDay", { amount: rupees(f.fine_amount), cap: f.fine_cap != null ? rupees(f.fine_cap) : "-", days: f.grace_days })}
                        {" · "}{t("fees.duesMadeCount", { n: number(f.dues) })}
                        {f.is_optional && ` · ${t("fees.takers", { n: number(f.takers) })}`}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {f.is_optional && <Button variant="outline" className="h-11" onClick={() => setTakers(f)}><UsersRound aria-hidden /> {t("fees.whoTakes")}</Button>}
                      {open && <Button variant="outline" className="h-11" aria-label={t("fees.changeFee")} onClick={() => askFee(d.year_id, f)}><Pencil aria-hidden /></Button>}
                      {open && !f.dues && <Button variant="outline" className="h-11" aria-label={t("fees.removeFee")} onClick={() => askRemove(f)}><Trash2 aria-hidden /></Button>}
                    </div>
                  </li>
                ))}
              </ul>
            ) : <Box><Empty title={t("fees.noFees")} text={open ? t("fees.noFeesText") : undefined} /></Box>}
          </section>
        )}
      </Load>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
      <AskDialog
        ask={takers && {
          title: t("fees.whoTakesOf", { head: localName({ name: takers.head, name_hi: takers.head_hi }), class: takers.class_name }), text: t("fees.whoTakesText"), yes: t("app.save"),
          fields: <Takers fee={takers} edit={rosterOpen} />,
          run: (f) => {
            // Only looking: a disabled list sends nothing, which would take everybody off
            if (!rosterOpen) return Promise.resolve();
            const students = f.getAll("takes").map((v) => {
              const own = f.get(`amount-${v}`) as string;
              return { student_id: Number(v), amount: own === "" ? null : Number(own) };
            });
            return get(school.PUT("/api/v1/fee-structures/{id}/students", { params: { path: { id: takers.id } }, body: { students } })).finally(() => void reload());
          },
        }}
        onClose={() => setTakers(null)}
      />
    </>
  );
}

function FeeFields({ fee, classes, heads }: { fee?: ClassFee; classes: Schema["ClassRow"][]; heads: Schema["FeeHead"][] }) {
  const { t } = useTranslation();
  const [fine, setFine] = useState<string>(fee?.fine_type ?? "NONE");
  const fixed = !!fee?.dues;
  return (
    <div className="grid max-h-[60vh] gap-4 overflow-y-auto pr-1">
      {/* What a fee is, cannot change: another class or head is another fee */}
      {fee && <input type="hidden" name="class" value={fee.class_id} />}
      {fee && <input type="hidden" name="head" value={fee.fee_head_id} />}
      <SelectField label={t("people.class")} name={fee ? undefined : "class"} defaultValue={fee?.class_id} disabled={!!fee} required>
        {classes.map((c) => <NativeSelectOption key={c.id} value={c.id}>{c.name}</NativeSelectOption>)}
      </SelectField>
      <SelectField label={t("fees.head")} name={fee ? undefined : "head"} defaultValue={fee?.fee_head_id} disabled={!!fee} required>
        {heads.map((h) => <NativeSelectOption key={h.id} value={h.id}>{localName(h)}</NativeSelectOption>)}
      </SelectField>
      {fixed && <input type="hidden" name="cycle" value={fee.cycle} />}
      <SelectField label={t("fees.cycleLabel")} name={fixed ? undefined : "cycle"} defaultValue={fee?.cycle ?? "MONTHLY"} disabled={fixed}>
        {CYCLES.map((c) => <NativeSelectOption key={c} value={c}>{t(`fees.cycle.${c}`)}</NativeSelectOption>)}
      </SelectField>
      <Field label={t("fees.amount")} name="amount" type="number" inputMode="decimal" min={0.01} step={0.01} required defaultValue={fee?.amount} readOnly={fixed} />
      <Field label={t("fees.dueDay")} name="due_day" type="number" min={1} max={28} required defaultValue={fee?.due_day ?? 10} readOnly={fixed} help={t("fees.dueDayHelp")} />
      <SelectField label={t("fees.lateFee")} name="fine_type" value={fine} onChange={(e) => setFine(e.target.value)}>
        {FINES.map((f) => <NativeSelectOption key={f} value={f}>{t(`fees.fine.${f}`)}</NativeSelectOption>)}
      </SelectField>
      {fine !== "NONE" && (
        <>
          <Field label={t(fine === "FLAT" ? "fees.fineFlat" : "fees.finePerDay")} name="fine_amount" type="number" inputMode="decimal" min={0.01} step={0.01} required defaultValue={fee?.fine_amount || 200} />
          {fine === "PER_DAY" && <Field label={t("fees.fineCap")} name="fine_cap" type="number" inputMode="decimal" min={0.01} step={0.01} defaultValue={fee?.fine_cap ?? ""} />}
          <Field label={t("fees.graceDays")} name="grace_days" type="number" min={0} max={60} defaultValue={fee?.grace_days ?? 0} help={t("fees.graceDaysHelp")} />
        </>
      )}
    </div>
  );
}

function Takers({ fee, edit }: { fee: ClassFee; edit: boolean }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["admin", "fees", "takers", fee.id], queryFn: () => get(school.GET("/api/v1/fee-structures/{id}/students", { params: { path: { id: fee.id } } })) });
  return (
    <div className="max-h-[50vh] overflow-y-auto pr-1">
      <Load q={q}>
        {(d) => d.students.length ? (
          <ul className="grid gap-2">
            {d.students.map((s) => (
              <li key={s.student_id} className="grid grid-cols-[minmax(0,1fr)_8rem] items-center gap-3 rounded-lg border p-3">
                <label className="flex min-h-11 items-center gap-3">
                  <input type="checkbox" name="takes" value={s.student_id} defaultChecked={s.takes} disabled={!edit} className="size-5 accent-primary" />
                  <span className="min-w-0">
                    <span className="block font-semibold break-words">{localName(s)}</span>
                    <span className="block text-sm text-muted-foreground tabular-nums">{s.section_name} · {s.admission_no}</span>
                  </span>
                </label>
                <Field label={t("fees.ownAmount")} name={`amount-${s.student_id}`} type="number" inputMode="decimal" min={0} step={0.01} defaultValue={s.amount ?? ""} placeholder={rupees(fee.amount)} disabled={!edit} />
              </li>
            ))}
          </ul>
        ) : <Empty title={t("fees.noStudents")} />}
      </Load>
    </div>
  );
}
