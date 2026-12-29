import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Clock, Copy, Layers, Pencil, Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Failure, get, owner, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { Heading } from "@/common/DataTable";
import { Field, SelectField } from "@/common/fields";
import { day, MODULE_ICON, Note, StudentCount, today, type Module } from "@/common/modules";
import { Empty, FormError, Load } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelectOption } from "@/components/ui/native-select";
import { number } from "@/i18n";
import { cn } from "@/lib/utils";

type Plan = Schema["PlanRow"];
type Info = Schema["ModuleInfo"];
type Part = Schema["SchoolModule"];
/** What the form starts with. Without an ID it adds a plan. */
type Draft = { id?: number; name: string; limit: string; modules: Module[] };

const usePlans = () => useQuery({ queryKey: ["super", "plans"], queryFn: () => get(owner.GET("/api/v1/super/plans")) });

/** Everything of the owner's panel is read again, but not who is logged in. */
function useReload() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ["super"], predicate: (x) => x.queryKey[1] !== "login" });
}

// ── All plans ───────────────────────────────────────────────────────────────

export function PlansPage() {
  const { t } = useTranslation();
  const reload = useReload();
  const q = usePlans();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);

  const offer = ({ id, name, is_active }: Plan) => setAsk({
    title: t(is_active ? "plans.retireAsk" : "plans.offerAsk", { name }),
    text: t(is_active ? "plans.retireText" : "plans.offerText"),
    yes: t(is_active ? "plans.retire" : "plans.offer"),
    run: () => get(owner.PUT("/api/v1/super/plans/{id}/active", { params: { path: { id } }, body: { is_active: !is_active } })).finally(() => void reload()),
  });
  const list = (d: Schema["Plans"], active: boolean) => (
    <ul className="grid gap-4 lg:grid-cols-2">
      {d.plans.filter((p) => p.is_active === active).map((p) => <PlanCard key={p.id} plan={p} infos={d.modules} onOpen={setDraft} onOffer={() => offer(p)} />)}
    </ul>
  );

  return (
    <>
      <Heading title={t("nav.plans")} text={t("plans.text")}>
        <Button size="lg" onClick={() => setDraft({ name: "", limit: "", modules: [] })}><Plus aria-hidden /> {t("plans.add")}</Button>
      </Heading>
      <section className="flex items-start gap-3 rounded-xl border p-4">
        <Layers className="mt-0.5 size-6 shrink-0 text-primary" aria-hidden />
        <div className="min-w-0">
          <h2 className="font-bold">{t("plans.base")}</h2>
          <p className="text-muted-foreground">{t("modules.BASE.line")}</p>
        </div>
      </section>
      <Load q={q}>
        {(d) => (
          <>
            {d.plans.some((p) => p.is_active) ? list(d, true) : <div className="rounded-xl border"><Empty title={t("plans.none")} text={t("plans.noneText")} /></div>}
            {d.plans.some((p) => !p.is_active) && (
              <section className="grid min-w-0 gap-3">
                <div>
                  <h2 className="text-xl font-bold">{t("plans.retired")}</h2>
                  <p className="text-muted-foreground">{t("plans.retiredText")}</p>
                </div>
                {list(d, false)}
              </section>
            )}
            {draft && <PlanForm key={draft.id ?? "new"} draft={draft} infos={d.modules} onClose={() => setDraft(null)} />}
          </>
        )}
      </Load>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

const copyOf = (name: string, t: (key: string, o: { name: string }) => string) => t("plans.copyName", { name: name.slice(0, 70) });

function PlanCard({ plan, infos, onOpen, onOffer }: { plan: Plan; infos: Info[]; onOpen: (d: Draft) => void; onOffer: () => void }) {
  const { t } = useTranslation();
  const inside = infos.filter((m) => plan.modules.includes(m.module));
  const draft = { limit: plan.max_students ? String(plan.max_students) : "", modules: plan.modules };
  const name = <span className="sr-only">: {plan.name}</span>;
  return (
    <li className="flex min-w-0 flex-col gap-4 rounded-xl border p-5">
      <div>
        <h3 className="text-xl font-bold break-words">{plan.name}</h3>
        <p className="text-muted-foreground">
          {plan.max_students ? t("plans.upTo", { n: number(plan.max_students) }) : t("plans.noLimit")}
          <span className="block">{t("plans.schools", { n: number(plan.schools) })}</span>
        </p>
      </div>
      <div className="grid gap-3">
        {plan.includes_all && <p className="font-semibold">{t("plans.everything")}</p>}
        <Parts title={t("plans.inside")} icon="yes" modules={inside.filter((m) => m.built)} none={t("plans.onlyBase")} />
        <Parts title={t("plans.later")} icon="later" modules={inside.filter((m) => !m.built)} />
        <Parts title={t("plans.outside")} icon="no" modules={infos.filter((m) => !plan.modules.includes(m.module))} />
      </div>
      <div className="mt-auto grid gap-3 border-t pt-4">
        {(plan.includes_all || plan.schools > 0) && <p className="text-sm">{t(plan.includes_all ? "plans.fixed" : "plans.inUse")}</p>}
        <div className="flex flex-wrap gap-2">
          {plan.includes_all || plan.schools > 0 ? (
            <Button variant="outline" className="h-11" onClick={() => onOpen({ ...draft, name: copyOf(plan.name, t) })}><Copy aria-hidden /> {t("plans.copy")}{name}</Button>
          ) : (
            <Button variant="outline" className="h-11" onClick={() => onOpen({ ...draft, id: plan.id, name: plan.name })}><Pencil aria-hidden /> {t("app.change")}{name}</Button>
          )}
          {!plan.includes_all && <Button variant="outline" className="h-11" onClick={onOffer}>{t(plan.is_active ? "plans.retire" : "plans.offer")}{name}</Button>}
        </div>
      </div>
    </li>
  );
}

const STATE = { yes: Check, later: Clock, no: X };

function Parts({ title, icon, modules, none }: { title: string; icon: keyof typeof STATE; modules: { module: Module }[]; none?: string }) {
  const { t } = useTranslation();
  const Icon = STATE[icon];
  if (!modules.length && !none) return null;
  return (
    <div>
      <h4 className="text-sm font-semibold text-muted-foreground">{title}</h4>
      {modules.length ? (
        <ul className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
          {modules.map(({ module }) => (
            <li key={module} className={cn("flex items-center gap-1.5", icon === "yes" ? "font-semibold" : "text-muted-foreground")}>
              <Icon className={cn("size-4 shrink-0", icon === "yes" && "text-success")} strokeWidth={icon === "later" ? 2 : 3} aria-hidden /> {t(`modules.${module}.name`)}
            </li>
          ))}
        </ul>
      ) : <p className="mt-1">{none}</p>}
    </div>
  );
}

function PlanForm({ draft, infos, onClose }: { draft: Draft; infos: Info[]; onClose: () => void }) {
  const { t } = useTranslation();
  const reload = useReload();
  const [id, setId] = useState(draft.id);
  const [name, setName] = useState(draft.name);
  const [limit, setLimit] = useState(draft.limit);
  const [modules, setModules] = useState(draft.modules);
  const m = useMutation<unknown>({
    mutationFn: () => {
      const body = { name: name.trim(), max_students: limit ? Number(limit) : null, modules };
      return id === undefined
        ? get(owner.POST("/api/v1/super/plans", { body }))
        : get(owner.PUT("/api/v1/super/plans/{id}", { params: { path: { id } }, body }));
    },
    onSuccess: () => { toast.success(t("app.saved")); void reload(); onClose(); },
    // It may be saved all the same, and only the answer was lost
    onError: () => void reload(),
  });
  const code = m.error instanceof Failure ? m.error.code : undefined;
  const taken = code === "already_exists";
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} disablePointerDismissal>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="pr-8 break-words">{id === undefined ? t("plans.add") : t("plans.changeOf", { name: draft.name })}</DialogTitle>
          <DialogDescription>{t("plans.formText")}</DialogDescription>
        </DialogHeader>
        <form className="grid min-w-0 gap-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
          <Field label={t("plans.name")} help={t("plans.nameHelp")} value={name} maxLength={80} required error={taken ? t("plans.nameTaken") : undefined} onChange={(e) => setName(e.target.value)} />
          <Field label={t("plans.limit")} help={t("plans.limitHelp")} type="number" inputMode="numeric" min={1} max={1_000_000} step={1} value={limit} onChange={(e) => setLimit(e.target.value)} />
          <fieldset className="min-w-0">
            <legend className="text-[15px] font-semibold">{t("plans.parts")}</legend>
            <p className="text-sm text-muted-foreground">{t("plans.partsHelp")}</p>
            <div className="mt-2 divide-y rounded-xl border">
              {infos.map(({ module, built }) => (
                <label key={module} className="flex min-h-11 cursor-pointer items-start gap-3 p-3">
                  <Checkbox className="mt-0.5" checked={modules.includes(module)} onCheckedChange={(on) => setModules(on ? [...modules, module] : modules.filter((x) => x !== module))} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <b className="font-semibold">{t(`modules.${module}.name`)}</b>
                      {!built && <Badge variant="outline"><Clock aria-hidden /> {t("plans.notBuilt")}</Badge>}
                    </span>
                    <span className="block text-sm text-muted-foreground">{t(`modules.${module}.line`)}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {!taken && <FormError error={m.error} />}
          {/* A school was put on it while this form was open: nothing typed is lost */}
          {code === "plan_in_use" && (
            <Button
              type="button" variant="outline" className="h-11 justify-self-start"
              onClick={() => { setId(undefined); if (name.trim() === draft.name) setName(copyOf(draft.name, t)); m.reset(); }}
            >
              <Copy aria-hidden /> {t("plans.copy")}
            </Button>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-11" onClick={onClose}>{t("app.cancel")}</Button>
            <Button type="submit" className="h-11" disabled={m.isPending}>{m.isPending ? t("rights.saving") : id === undefined ? t("plans.add") : t("app.save")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── One school ──────────────────────────────────────────────────────────────

/** Whether the school has it, as the server works it out: what is set for this school goes before the plan. */
const has = (m: Part) => m.built && (m.switch?.on ?? m.by_plan);

/** The plan of one school, and what is set for that school alone. The content of a dialog. */
export function SchoolPlan({ school }: { school: Pick<Schema["SchoolRow"], "id" | "name" | "code"> }) {
  const { t } = useTranslation();
  const [moving, setMoving] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const q = useQuery({
    queryKey: ["super", "school-plan", school.id],
    queryFn: () => get(owner.GET("/api/v1/super/schools/{id}/plan", { params: { path: { id: school.id } } })),
  });
  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-8 break-words">{t("plans.planOf", { name: school.name })}</DialogTitle>
        <DialogDescription>{school.code}</DialogDescription>
      </DialogHeader>
      <Load q={q}>
        {(d) => {
          const on = !!d.plan_id;
          const close = () => { setMoving(false); button.current?.focus(); };
          const rows = (built: boolean) => (
            <ul className="divide-y rounded-xl border">
              {d.modules.filter((m) => m.built === built).map((m) => <PartRow key={m.module} schoolId={school.id} part={m} fixed={!on} />)}
            </ul>
          );
          return (
            <>
              <section className="grid min-w-0 gap-4 rounded-xl border p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 basis-48">
                    <h3 className="text-sm font-semibold text-muted-foreground">{t("plans.now")}</h3>
                    <p className="text-lg font-bold break-words">{d.plan ?? t("plans.noPlan")}</p>
                    {!on && <p className="text-muted-foreground">{t("plans.noPlanText")}</p>}
                  </div>
                  <Button ref={button} variant="outline" className="h-11" aria-expanded={moving} onClick={() => (moving ? close() : setMoving(true))}>
                    {t(on ? "plans.move" : "plans.choose")}
                  </Button>
                </div>
                <StudentCount students={d.students} limit={d.student_limit} reached={t("plans.reached")} />
                {moving && <MoveForm schoolId={school.id} now={d} onClose={close} />}
              </section>
              <section className="grid min-w-0 gap-2">
                <h3 className="text-lg font-bold">{t("plans.parts")}</h3>
                <p className="text-sm text-muted-foreground">{t("plans.ownText")}</p>
                {rows(true)}
              </section>
              {d.modules.some((m) => !m.built) && (
                <section className="grid min-w-0 gap-2">
                  <h3 className="text-lg font-bold">{t("plans.notBuilt")}</h3>
                  <p className="text-sm text-muted-foreground">{t("plans.notBuiltText")}</p>
                  {rows(false)}
                </section>
              )}
            </>
          );
        }}
      </Load>
    </>
  );
}

function MoveForm({ schoolId, now, onClose }: { schoolId: number; now: Schema["SchoolPlan"]; onClose: () => void }) {
  const { t } = useTranslation();
  const reload = useReload();
  const plans = usePlans();
  const [picked, setPicked] = useState("");
  const m = useMutation({
    mutationFn: (plan_id: number) => get(owner.PUT("/api/v1/super/schools/{id}/plan", { params: { path: { id: schoolId } }, body: { plan_id } })),
    onSuccess: () => { toast.success(t("app.saved")); void reload(); onClose(); },
    // It may be saved all the same, and only the answer was lost
    onError: () => void reload(),
  });
  return (
    <div className="border-t pt-4">
      <Load q={plans}>
        {(d) => {
          const others = d.plans.filter((p) => p.is_active && p.id !== now.plan_id);
          const to = others.find((p) => String(p.id) === picked);
          if (!others.length) return <p className="font-medium">{t("plans.noOther")}</p>;
          return (
            <form className="grid min-w-0 gap-4" onSubmit={(e) => { e.preventDefault(); if (to) m.mutate(to.id); }}>
              <SelectField label={t("plans.newPlan")} value={to ? picked : ""} required autoFocus onChange={(e) => { setPicked(e.target.value); m.reset(); }}>
                <NativeSelectOption value="">{t("people.choose")}</NativeSelectOption>
                {others.map((p) => <NativeSelectOption key={p.id} value={p.id}>{p.name}</NativeSelectOption>)}
              </SelectField>
              <div role="status" className="empty:hidden">{to && <WhatChanges now={now} to={to} />}</div>
              <FormError error={m.error} />
              <DialogFooter className="pt-0">
                <Button type="button" variant="outline" className="h-11" onClick={onClose}>{t("app.cancel")}</Button>
                <Button type="submit" className="h-11" disabled={!to || m.isPending}>{t(m.isPending ? "rights.saving" : "plans.moveNow")}</Button>
              </DialogFooter>
            </form>
          );
        }}
      </Load>
    </div>
  );
}

/** Said before the school is moved: what goes, what comes, and what stays whatever the plan says. */
function WhatChanges({ now, to }: { now: Schema["SchoolPlan"]; to: Plan }) {
  const { t } = useTranslation();
  // Without a plan the server does not show what is set for the school alone, so it cannot be told here
  const unsure = !now.plan_id;
  // Each part with what the new plan says of it
  const parts = now.modules.map((m) => ({ ...m, had: has(m), by_plan: to.modules.includes(m.module) }));
  const loses = parts.filter((m) => m.had && !has(m));
  const gets = parts.filter((m) => !m.had && has(m));
  const own = parts.filter((m) => m.built && m.switch);
  return (
    <div className="grid min-w-0 gap-3 rounded-xl border border-black p-4">
      <h4 className="font-bold">{t("plans.changes")}</h4>
      {loses.length > 0 && (
        <div className="grid gap-1">
          <Parts title={t("plans.loses")} icon="no" modules={loses} />
          {loses.map((m) => <p key={m.module} className="text-sm">{t(`modules.${m.module}.off`, "")}</p>)}
        </div>
      )}
      <Parts title={t("plans.gets")} icon="yes" modules={gets} />
      {gets.filter((m) => m.hidden).map((m) => <p key={m.module} className="text-sm">{t(`modules.${m.module}.name`)}: {t("plans.hidden")}</p>)}
      {!loses.length && !gets.length && <p>{t("plans.same")}</p>}
      {own.length > 0 && (
        <div>
          <h5 className="text-sm font-semibold text-muted-foreground">{t("plans.staysSet")}</h5>
          <ul>
            {own.map((m) => <li key={m.module}>{t(`modules.${m.module}.name`)}: <SwitchText part={m} /></li>)}
          </ul>
        </div>
      )}
      {unsure && <p className="text-sm">{t("plans.maybeSet")}</p>}
      <p className="font-medium">{to.max_students ? t("plans.upTo", { n: number(to.max_students) }) : t("plans.noLimit")}</p>
      {!!to.max_students && now.students > to.max_students && <Note>{t("plans.tooMany", { n: number(now.students) })}</Note>}
      <p className="text-sm">{t("plans.kept")} {t("plans.logged")}</p>
    </div>
  );
}

/** "Given to this school, last day 31/03/2027" */
function SwitchText({ part: { switch: own, by_plan } }: { part: Part }) {
  const { t } = useTranslation();
  if (!own) return t(by_plan ? "plans.why.plan" : "plans.why.notPlan");
  return `${t(!own.on ? "plans.why.taken" : by_plan ? "plans.why.both" : "plans.why.given")}${own.ends_on ? `, ${t("rights.until", { date: day(own.ends_on) })}` : ""}`;
}

type Choice = "" | "on" | "off";

function PartRow({ schoolId, part, fixed }: { schoolId: number; part: Part; fixed: boolean }) {
  const { t } = useTranslation();
  const reload = useReload();
  const { module, built, by_plan, switch: own, hidden } = part;
  const now: Choice = own ? (own.on ? "on" : "off") : "";
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<Choice>("");
  const button = useRef<HTMLButtonElement>(null);
  const m = useMutation({
    mutationFn: (body: Schema["SetSwitch"]) => get(owner.PUT("/api/v1/super/schools/{id}/modules/{module}", { params: { path: { id: schoolId, module } }, body })),
    onSuccess: () => { toast.success(t("app.saved")); void reload(); close(); },
    // It may be saved all the same, and only the answer was lost
    onError: () => void reload(),
  });
  const close = () => { setOpen(false); m.reset(); button.current?.focus(); };
  const start = () => { setChoice(now); setOpen(true); };

  const name = t(`modules.${module}.name`);
  const had = has(part);
  const then = built && (choice ? choice === "on" : by_plan);
  const Icon = MODULE_ICON[module];
  const State = part.on ? Check : X;
  return (
    <li className="grid min-w-0 gap-3 p-4">
      <div className="flex items-start justify-between gap-3">
        <Icon className="mt-0.5 size-5 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <h4 className="font-semibold">{name}</h4>
          {built && (
            <p className="flex items-start gap-1.5">
              <State className={cn("mt-1 size-4 shrink-0", part.on ? "text-success" : "text-muted-foreground")} strokeWidth={3} aria-hidden />
              <span className="min-w-0">{t(part.on ? "plans.yes" : had ? "plans.hidden" : "plans.no")}</span>
            </p>
          )}
          <p className={cn("text-sm", own ? "font-semibold" : "text-muted-foreground")}><SwitchText part={part} /></p>
          {own?.reason && <p className="text-sm break-words text-muted-foreground">{t("plans.reasonIs", { text: own.reason })}</p>}
          {!built && hidden && <p className="text-sm text-muted-foreground">{t("plans.hidden")}</p>}
        </div>
        <Button ref={button} variant="outline" className="h-11 max-sm:px-3" disabled={fixed} aria-expanded={open} onClick={() => (open ? close() : start())}>
          <Pencil aria-hidden /> <span className="max-sm:sr-only">{t("app.change")}</span><span className="sr-only"> {name}</span>
        </Button>
      </div>
      {open && !fixed && (
        <form
          className="grid min-w-0 gap-4 border-t pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const text = (key: string) => String(f.get(key) ?? "").trim() || null;
            m.mutate(choice ? { on: choice === "on", ends_on: text("ends_on"), reason: text("reason") } : { on: null });
          }}
        >
          <SelectField label={t("plans.forSchool")} value={choice} autoFocus onChange={(e) => { setChoice(e.target.value as Choice); m.reset(); }}>
            <NativeSelectOption value="">{t("plans.asPlan")}: {t(by_plan ? "plans.why.plan" : "plans.why.notPlan")}</NativeSelectOption>
            <NativeSelectOption value="on">{t("plans.give")}</NativeSelectOption>
            <NativeSelectOption value="off">{t("plans.take")}</NativeSelectOption>
          </SelectField>
          {had !== then && (
            <Note>{then ? t("plans.willGet") : `${t("plans.willLose")} ${t(`modules.${module}.off`, "")} ${t("plans.kept")}`}</Note>
          )}
          {choice && (
            // The day and the reason of a gift are not those of taking it away
            <div key={choice} className="grid min-w-0 gap-4">
              <Field label={t("rights.lastDay")} help={t("plans.lastDayHelp")} name="ends_on" type="date" min={today()} defaultValue={(choice === now && own?.ends_on) || ""} />
              <Field label={t("plans.reason")} name="reason" maxLength={300} defaultValue={(choice === now && own?.reason) || ""} />
            </div>
          )}
          <p className="text-sm font-medium">{t(choice ? "plans.loggedReason" : "plans.logged")}</p>
          <FormError error={m.error} />
          <DialogFooter className="pt-0">
            <Button type="button" variant="outline" className="h-11" onClick={close}>{t("app.cancel")}</Button>
            <Button type="submit" className="h-11" disabled={m.isPending}>{m.isPending ? t("rights.saving") : t("app.save")}</Button>
          </DialogFooter>
        </form>
      )}
    </li>
  );
}
