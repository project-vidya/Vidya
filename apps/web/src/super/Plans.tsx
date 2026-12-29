import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Clock, Copy, Layers, Minus, Pencil, Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Failure, get, owner, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { Heading } from "@/common/DataTable";
import { Field, SelectField } from "@/common/fields";
import { asPlan, compare, decide, groupsOf, inEveryPlan, inPlan, type Module } from "@vidya/shared";
import { day, MODULE_ICON, Note, StudentCount, today } from "@/common/modules";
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
      <section className="grid gap-2 rounded-xl border p-4">
        <h2 className="font-bold">{t("plans.base")}</h2>
        {(["BASE", "EVERYDAY"] as const).map((x) => {
          const Icon = x === "BASE" ? Layers : MODULE_ICON[x];
          return (
            <p key={x} className="flex items-start gap-3">
              <Icon className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
              <span className="min-w-0"><b className="font-semibold">{t(`modules.${x}.name`)}</b> <span className="block text-muted-foreground">{t(`modules.${x}.line`)}</span></span>
            </p>
          );
        })}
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
  // What is in every plan stands above all cards
  const all = infos.filter((m) => !inEveryPlan(m));
  const parts = all.filter((m) => m.group);
  const inside = parts.filter((m) => inPlan(plan.modules, m));
  // A group with one built part stands among what the school gets, and says itself what is not there yet
  const started = (m: Info) => inside.some((x) => x.group === m.group && x.built);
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
        <Parts title={t("plans.inside")} icon="yes" all={all} parts={inside.filter(started)} none={t("plans.onlyBase")} />
        <Parts title={t("plans.later")} icon="later" all={all} parts={inside.filter((m) => !started(m))} />
        <Parts title={t("plans.outside")} icon="no" all={all} parts={parts.filter((m) => !inside.includes(m))} />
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

/** Parts in one line for each group: "Transport" when it is the whole group, else "LMS: Timetable, Assignments". `all`: every group with all its parts. */
function Parts({ title, icon, all, parts, none }: { title: string; icon: keyof typeof STATE; all: Info[]; parts: Info[]; none?: string }) {
  const { t } = useTranslation();
  const Icon = STATE[icon];
  const names = (list: Info[]) => list.map((m) => t(`modules.${m.module}.name`)).join(", ");
  const lines = groupsOf(all).map(({ group, parts: its }) => {
    const named = its.filter((m) => parts.some((p) => p.module === m.module));
    return { group, named, whole: named.length === its.length, missing: icon === "yes" ? named.filter((m) => !m.built) : [] };
  }).filter((x) => x.named.length);
  if (!lines.length && !none) return null;
  return (
    <div>
      <h4 className="text-sm font-semibold text-muted-foreground">{title}</h4>
      {lines.length ? (
        <ul className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
          {lines.map(({ group, named, whole, missing }) => (
            <li key={group.module} className={cn("flex min-w-0 items-start gap-1.5", icon !== "yes" && "text-muted-foreground")}>
              <Icon className={cn("mt-1 size-4 shrink-0", icon === "yes" && "text-success")} strokeWidth={icon === "later" ? 2 : 3} aria-hidden />
              <span className="min-w-0">
                <span className={cn(icon === "yes" && "font-semibold")}>{names([group])}{!whole && `: ${names(named)}`}</span>
                {missing.length > 0 && <span className="block text-sm text-muted-foreground">{t("plans.notBuilt")}: {names(missing)}</span>}
              </span>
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
  const groups = groupsOf(infos.filter((x) => !inEveryPlan(x)));
  // Only parts are kept: a group is ticked when all its parts are
  const [chosen, setChosen] = useState(() => groups.flatMap((g) => g.parts).filter((x) => inPlan(draft.modules, x)).map((x) => x.module));
  const tick = (parts: Info[], on: boolean) => setChosen((old) => [...old.filter((x) => !parts.some((p) => p.module === x)), ...(on ? parts.map((p) => p.module) : [])]);
  const m = useMutation<unknown>({
    mutationFn: () => {
      const body = { name: name.trim(), max_students: limit ? Number(limit) : null, modules: asPlan(infos.filter((x) => !inEveryPlan(x)), chosen) };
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
      <DialogContent className="sm:max-w-2xl">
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
              {groups.map(({ group, parts }) => {
                const ticked = parts.filter((p) => chosen.includes(p.module)).length;
                return (
                  <div key={group.module} role="group" aria-label={t(`modules.${group.module}.name`)}>
                    <Tick info={group} missing={!group.built} checked={ticked === parts.length} some={ticked > 0 && ticked < parts.length} onChange={(on) => tick(parts, on)} />
                    <div className="grid pb-2 pl-8 sm:grid-cols-2">
                      {parts.map((p) => <Tick key={p.module} info={p} missing={group.built && !p.built} checked={chosen.includes(p.module)} onChange={(on) => tick([p], on)} />)}
                    </div>
                  </div>
                );
              })}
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

/** `some`: a group with only some of its parts. `missing`: not built yet, said once for a group that has nothing yet. */
function Tick({ info: { module, group }, missing, checked, some, onChange }: { info: Info; missing: boolean; checked: boolean; some?: boolean; onChange: (on: boolean) => void }) {
  const { t } = useTranslation();
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 px-3 py-2.5">
      <Checkbox className="mt-0.5" checked={checked} indeterminate={some} onCheckedChange={onChange} />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <b className={group ? "font-medium" : "font-bold"}>{t(`modules.${module}.name`)}</b>
          {missing && <NotBuilt />}
        </span>
        <span className="block text-sm text-muted-foreground">{t(`modules.${module}.line`)}</span>
      </span>
    </label>
  );
}

function NotBuilt() {
  const { t } = useTranslation();
  return <Badge variant="outline"><Clock aria-hidden /> {t("plans.notBuilt")}</Badge>;
}

// ── One school ──────────────────────────────────────────────────────────────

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
          const rows = (built: boolean) => groupsOf(d.modules).filter((g) => g.group.built === built).map(({ group, parts }) => (
            <Group key={group.module} schoolId={school.id} all={d.modules} group={group} parts={parts} fixed={!on} />
          ));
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
              {d.modules.some((m) => !m.group && !m.built) && (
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
  const why = useWhy();
  // Without a plan the server does not show what is set for the school alone, so it cannot be told here
  const unsure = !now.plan_id;
  const then = now.modules.map((m) => ({ ...m, by_plan: inPlan(to.modules, m) }));
  const own = then.filter((m) => m.switch);
  return (
    <div className="grid min-w-0 gap-3 rounded-xl border border-black p-4">
      <h4 className="font-bold">{t("plans.changes")}</h4>
      <Difference before={now.modules} after={then} none={t("plans.same")} />
      {own.length > 0 && (
        <div>
          <h5 className="text-sm font-semibold text-muted-foreground">{t("plans.staysSet")}</h5>
          <ul>
            {own.map((m) => <li key={m.module}>{t(`modules.${m.module}.name`)}: {why(then, m)}</li>)}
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

/** What the school loses and gets between two states, with what stops for it. */
function Difference({ before, after, none }: { before: Part[]; after: Part[]; none?: string }) {
  const { t } = useTranslation();
  const { loses, gets } = compare(before, after);
  if (!loses.length && !gets.length) return none && <p>{none}</p>;
  return (
    <>
      {loses.length > 0 && (
        <div className="grid gap-1">
          <Parts title={t("plans.loses")} icon="no" all={after} parts={loses} />
          {loses.map((m) => <p key={m.module} className="text-sm">{t(`modules.${m.module}.off`, "")}</p>)}
        </div>
      )}
      <Parts title={t("plans.gets")} icon="yes" all={after} parts={gets} />
      {gets.filter((m) => m.hidden).map((m) => <p key={m.module} className="text-sm">{t(`modules.${m.module}.name`)}: {t("plans.hidden")}</p>)}
    </>
  );
}

/** Why it is as it is: by the plan, set for its group, or set for itself. "Given to this school, last day 31/03/2027" */
function useWhy() {
  const { t } = useTranslation();
  return (all: Part[], m: Part) => {
    const { by } = decide(all, m);
    if (!by?.switch) {
      const some = !m.group && all.some((p) => p.group === m.module && p.by_plan);
      return t(`plans.why.${m.by_plan ? (inEveryPlan(m) ? "everyPlan" : "plan") : some ? "partly" : "notPlan"}`);
    }
    const { on, ends_on } = by.switch;
    const what = by === m
      ? t(`plans.why.${!on ? "taken" : m.by_plan ? "both" : "given"}`)
      : t(on ? "plans.why.groupGiven" : "plans.why.groupTaken", { group: t(`modules.${by.module}.name`) });
    return ends_on ? `${what}, ${t("rights.until", { date: day(ends_on) })}` : what;
  };
}

type RowProps = { schoolId: number; all: Part[]; fixed: boolean };

/** A group with its parts under it. Folded while nothing of it is built, unless something is set for one of its parts. */
function Group({ group, parts, ...row }: RowProps & { group: Part; parts: Part[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(group.built || parts.some((p) => p.switch));
  return (
    <div className="min-w-0 rounded-xl border">
      <PartRow {...row} part={group} parts={parts} />
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="group/parts border-t">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 text-sm font-semibold [&::-webkit-details-marker]:hidden">
          <ChevronDown className="size-5 shrink-0 transition-transform group-open/parts:rotate-180" aria-hidden />
          {t("plans.partsOf", { name: t(`modules.${group.module}.name`), n: number(parts.length) })}
        </summary>
        <ul className="divide-y border-t sm:pl-7">
          {parts.map((p) => <li key={p.module}><PartRow {...row} part={p} group={group} /></li>)}
        </ul>
      </details>
    </div>
  );
}

const SHOWN = { yes: Check, some: Minus, hidden: X, no: X };

/** Of a group: "some" also when it was taken away or is not in the plan and a part is there all the same, and "hidden" when the school hides all it has. */
function shownAs(all: Part[], m: Part, parts: Part[]): keyof typeof SHOWN {
  if (!decide(all, m).has) return "no";
  if (!m.on) return "hidden";
  const whole = !!m.group || (m.switch?.on ?? m.by_plan);
  return whole && parts.every((p) => p.on || !p.built) ? "yes" : "some";
}

type Choice = "" | "on" | "off";

/** One line, and the form that changes it: a group with its `parts`, or a part with its `group`. */
function PartRow({ schoolId, all, fixed, part, parts = [], group }: RowProps & { part: Part; parts?: Part[]; group?: Part }) {
  const { t } = useTranslation();
  const reload = useReload();
  const why = useWhy();
  const { module, built, switch: own, hidden } = part;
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
  const state = shownAs(all, part, parts);
  /** Everything as it would be with this set here */
  const having = (choice: Choice) => all.map((x) => (x === part ? { ...x, switch: choice ? { on: choice === "on" } : null } : x));
  const without = having("");
  const then = having(choice);
  const { loses, gets } = compare(all, then);
  const ownParts = parts.filter((p) => p.switch);
  const Icon = MODULE_ICON[module];
  const State = SHOWN[state];
  const Name = group ? "h5" : "h4";
  return (
    <div className="grid min-w-0 gap-3 p-4">
      <div className="flex items-start justify-between gap-3">
        <Icon className="mt-0.5 size-5 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Name className={group ? "font-semibold" : "text-base font-bold"}>{name}</Name>
            {!built && group?.built && <NotBuilt />}
          </div>
          {built && (
            <p className="flex items-start gap-1.5">
              <State className={cn("mt-1 size-4 shrink-0", state === "yes" ? "text-success" : state === "some" ? "text-foreground" : "text-muted-foreground")} strokeWidth={3} aria-hidden />
              <span className="min-w-0">{t(`plans.${state}`)}</span>
            </p>
          )}
          <p className={cn("text-sm", own ? "font-semibold" : "text-muted-foreground")}>{why(all, part)}</p>
          {own && group?.switch && <p className="text-sm">{t("plans.why.before", { group: t(`modules.${group.module}.name`) })}</p>}
          {own?.reason && <p className="text-sm break-words text-muted-foreground">{t("plans.reasonIs", { text: own.reason })}</p>}
          {!built && hidden && group && decide(all, group).has && <p className="text-sm text-muted-foreground">{t("plans.hidden")}</p>}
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
            <NativeSelectOption value="">{t(group?.switch ? "plans.asGroup" : "plans.asPlan")}: {why(without, without.find((x) => x.module === module)!)}</NativeSelectOption>
            <NativeSelectOption value="on">{t("plans.give")}</NativeSelectOption>
            <NativeSelectOption value="off">{t("plans.take")}</NativeSelectOption>
          </SelectField>
          {group && gets.length > 0 && <Note>{t("plans.willGet")} {hidden && t("plans.hidden")}</Note>}
          {group && loses.length > 0 && <Note>{t("plans.willLose")} {t(`modules.${module}.off`, "")} {t("plans.kept")}</Note>}
          {!group && (loses.length > 0 || gets.length > 0 || ownParts.length > 0) && (
            <div role="status" className="grid min-w-0 gap-3 rounded-xl border border-black p-4">
              <Difference before={all} after={then} />
              {ownParts.length > 0 && (
                <div>
                  <h5 className="text-sm font-semibold text-muted-foreground">{t("plans.ownParts")}</h5>
                  <ul>{ownParts.map((p) => <li key={p.module}>{t(`modules.${p.module}.name`)}: {why(all, p)}</li>)}</ul>
                </div>
              )}
              {loses.length > 0 && <p className="text-sm">{t("plans.kept")}</p>}
            </div>
          )}
          {choice && (
            // The day and the reason of a gift are not those of taking it away
            <div key={choice} className="grid min-w-0 gap-4">
              <Field label={t("rights.lastDay")} help={t(group ? "plans.lastDayHelpPart" : "plans.lastDayHelp")} name="ends_on" type="date" min={today()} defaultValue={(choice === now && own?.ends_on) || ""} />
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
    </div>
  );
}
