import { moveUpSuggestion } from "@vidya/shared";
import { useMutation, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { Check, Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { SelectField } from "@/common/fields";
import { Empty, FormError, Load } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { number } from "@/i18n";
import { today } from "./PersonForm";
import { may, useMe, useReload, uses } from "./session";

type Outcome = Schema["Outcome"];
type Classes = Schema["ClassRow"][];
const OUTCOMES: Outcome[] = ["PROMOTED", "REPEATED", "PASSED_OUT", "LEFT", "STUDYING"];
/** The server takes this many students at a time */
const AT_ONCE = 200;
/** 2026-04-01 as 01/04/2026 */
const day = (iso: string) => iso.split("-").reverse().join("/");

export function YearPart() {
  const { t } = useTranslation();
  const manages = may(useMe(), "MANAGE_YEAR");
  const reload = useReload();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [params, setParams] = useSearchParams();
  const sectionId = Number(params.get("section"));
  const years = useQuery({ queryKey: ["admin", "years"], queryFn: () => get(school.GET("/api/v1/years")) });
  const classes = useQuery({ queryKey: ["admin", "classes"], queryFn: () => get(school.GET("/api/v1/classes")) });
  const done = () => void reload();

  const add = () => setAsk({
    title: t("year.addAsk"), yes: t("year.add"),
    run: () => get(school.POST("/api/v1/years")),
    done,
  });
  const start = (next: Schema["YearRow"]) => setAsk({
    title: t("year.startAsk", { year: next.name }), text: [today() < next.starts_on && t("year.early", { date: day(next.starts_on) }), t("year.startText")].filter(Boolean).join(" "),
    yes: t("year.start", { year: next.name }), said: t("year.started", { year: next.name }),
    run: () => get(school.POST("/api/v1/years/{id}/start", { params: { path: { id: next.id } } })),
    done,
  });

  return (
    <>
      <Load q={years}>
        {(rows) => {
          const at = rows.findIndex((y) => y.is_current);
          const current = rows[at];
          // Oldest first, so the next one follows the current one
          const next = current && rows[at + 1];
          if (!current) return <div className="rounded-xl border"><Empty title={t("error.no_current_year")} /></div>;
          return (
            <>
              <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {rows.map((y) => (
                  <li key={y.id} className="grid gap-1 rounded-xl border p-4">
                    <p className="flex flex-wrap items-center gap-2 text-lg font-semibold">
                      {y.name} {y.is_current && <Badge variant="success">{t("year.current")}</Badge>}
                    </p>
                    <p className="text-muted-foreground tabular-nums">{day(y.starts_on)} - {day(y.ends_on)}</p>
                    <p className="text-muted-foreground">{t("setup.studentsN", { n: number(y.students) })}</p>
                  </li>
                ))}
              </ul>
              {next && <p className="font-semibold">{current.not_moved ? t("year.notMoved", { n: number(current.not_moved) }) : t("year.allMoved")}</p>}
              {manages && (
                <>
                  <Step title={t("year.step1")}>
                    {next
                      ? <p>{t("year.added", { year: next.name })}</p>
                      : <Button className="h-11 justify-self-start" onClick={add}><Plus aria-hidden /> {t("year.add")}</Button>}
                  </Step>
                  {next ? (
                    <NewYear next={next} sectionId={sectionId} classes={classes} onSection={(id) => setParams({ part: "year", section: id }, { replace: true })} onStart={() => start(next)} />
                  ) : (
                    <Step title={t("year.step3")}>
                      <p className="text-muted-foreground">{t("year.addFirst")}</p>
                      <Button className="h-11 justify-self-start" disabled>{t("year.step3Button")}</Button>
                    </Step>
                  )}
                </>
              )}
            </>
          );
        }}
      </Load>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

function Step({ title, done, children }: { title: string; done?: boolean; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <section className="grid min-w-0 gap-3 rounded-xl border p-4">
      <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold">
        {title} {done && <Badge variant="success"><Check aria-hidden /> {t("newYear.done")}</Badge>}
      </h2>
      {children}
    </section>
  );
}

type StepName = Schema["YearStep"];

/** The six steps to the next year, then its start. Each step copies only into the new year, so it can be done again. */
function NewYear({ next, sectionId, classes, onSection, onStart }: {
  next: Schema["YearRow"]; sectionId: number; classes: UseQueryResult<Classes>; onSection: (id: string) => void; onStart: () => void;
}) {
  const { t } = useTranslation();
  const reload = useReload();
  const me = useMe();
  const calendar = uses(me, "CALENDAR");
  const study = uses(me, "STUDY");
  const path = { id: next.id };
  const q = useQuery({ queryKey: ["admin", "year-steps", next.id], queryFn: () => get(school.GET("/api/v1/years/{id}/steps", { params: { path } })) });
  const m = useMutation({
    mutationFn: (step: StepName) => get(school.POST("/api/v1/years/{id}/steps/{step}", { params: { path: { id: next.id, step } } })),
    onSuccess: () => toast.success(t("newYear.saidDone")),
    onSettled: () => void reload(),
  });
  return (
    <Load q={q}>
      {(d) => {
        const done = (step: StepName) => d.steps.find((s) => s.step === step)?.done ?? false;
        const needs: Partial<Record<StepName, Schema["Permission"]>> = {
          DATES: calendar ? "CHANGE_CALENDAR" : undefined,
          SUBJECTS: study ? "CHANGE_SYLLABUS" : undefined,
          FEES: d.uses_fees ? "MANAGE_FEES" : undefined,
        };
        const doIt = (step: StepName) => {
          const right = needs[step];
          const missing = right && !may(me, right, true);
          return (
            <div className="flex flex-wrap items-center gap-3">
              <Button className="h-11" variant={done(step) ? "outline" : "default"} disabled={m.isPending || missing} onClick={() => m.mutate(step)}>
                {done(step) ? t("newYear.again") : t("newYear.doIt")}
              </Button>
              {missing && <p className="text-muted-foreground">{t("newYear.needsPermission", { name: t(`rights.${right}.name`) })}</p>}
              {m.variables === step && <FormError error={m.error} />}
            </div>
          );
        };
        return (
          <>
            <h2 className="text-xl font-bold">{t("newYear.title", { year: d.name })}</h2>
            <p className="text-muted-foreground">{t("newYear.text", { from: d.from_name })}</p>
            <Step title={t("newYear.step.DATES", { year: d.name })} done={done("DATES")}>
              <p className="tabular-nums">{t("newYear.dates", { from: day(d.starts_on), to: day(d.ends_on) })}</p>
              {calendar && <p>{t("newYear.holidays", { before: number(d.holidays_before), now: number(d.holidays_now) })}</p>}
              {doIt("DATES")}
            </Step>
            <Step title={t("newYear.step.MOVE_UP")} done={d.not_moved === 0}>
              <p className="font-semibold">{d.not_moved ? t("year.notMoved", { n: number(d.not_moved) }) : t("year.allMoved")}</p>
              <Load q={classes}>
                {(all) => {
                  const known = all.some((c) => c.sections.some((s) => s.id === sectionId));
                  return (
                    <>
                      <div className="max-w-sm">
                        <SelectField label={t("year.pick")} value={known ? sectionId : ""} onChange={(e) => onSection(e.target.value)}>
                          <NativeSelectOption value="">{t("people.choose")}</NativeSelectOption>
                          {all.flatMap((c) => c.sections.map((s) => (
                            <NativeSelectOption key={s.id} value={s.id}>{t("people.class")} {c.name}-{s.name} ({number(s.students)})</NativeSelectOption>
                          )))}
                        </SelectField>
                      </div>
                      {known && <MoveSection key={sectionId} sectionId={sectionId} classes={all} />}
                    </>
                  );
                }}
              </Load>
            </Step>
            <Step title={t("newYear.step.LEAVERS")} done={done("LEAVERS")}>
              <p>{t("newYear.leaversText")}</p>
              {d.leavers.length ? (
                <ul className="grid gap-1">
                  {d.leavers.map((l) => (
                    <li key={l.id} className="break-words">
                      <b>{l.name}</b> <span className="text-muted-foreground tabular-nums">{l.admission_no}, {l.class_name}-{l.section_name}</span>: {t(`year.${l.outcome}`)}{l.tc && `, ${t("newYear.withTc")}`}
                    </li>
                  ))}
                  {d.leavers_total > d.leavers.length && <li className="text-muted-foreground">{t("office.todo.more", { n: number(d.leavers_total - d.leavers.length) })}</li>}
                </ul>
              ) : <p className="text-muted-foreground">{t("newYear.noLeavers")}</p>}
              {doIt("LEAVERS")}
            </Step>
            <Step title={t("newYear.step.SECTIONS")} done={done("SECTIONS")}>
              <p>{t("newYear.sectionsText")}</p>
              <ul className="grid gap-1">
                {d.sections.map((s) => (
                  <li key={s.section_id}><b>{s.class_name}-{s.section_name}</b>: {s.class_teacher ?? <span className="text-muted-foreground">{t("newYear.noClassTeacher")}</span>}</li>
                ))}
              </ul>
              <Link className="justify-self-start font-semibold text-primary underline underline-offset-4" to="/admin/setup?part=classes">{t("newYear.changeClasses")}</Link>
              {doIt("SECTIONS")}
            </Step>
            <Step title={t("newYear.step.SUBJECTS")} done={done("SUBJECTS")}>
              <p>{t("newYear.subjects", { before: number(d.subjects_before), now: number(d.subjects_now) })}</p>
              {study && <p>{t("newYear.syllabus", { before: number(d.syllabus_before), now: number(d.syllabus_now) })}</p>}
              <p>{t("newYear.atStart", { teachers: number(d.teachers), lessons: number(d.lessons) })}</p>
              {doIt("SUBJECTS")}
            </Step>
            <Step title={t("newYear.step.FEES", { year: d.name })} done={done("FEES")}>
              {d.uses_fees ? (
                <>
                  <p>{t("newYear.fees", { before: number(d.fees_before), now: number(d.fees_now), year: d.name })}</p>
                  <Link className="justify-self-start font-semibold text-primary underline underline-offset-4" to={`/admin/fees/setup?year=${d.year_id}`}>{t("newYear.changeFees")}</Link>
                </>
              ) : <p className="text-muted-foreground">{t("newYear.noFees")}</p>}
              {doIt("FEES")}
            </Step>
            <Step title={t("newYear.startTitle", { year: d.name })}>
              {!d.ready && <p className="text-muted-foreground">{t("newYear.locked")}</p>}
              {d.ready && <p>{t("newYear.ready", { date: day(d.starts_on) })}</p>}
              <Button className="h-11 justify-self-start" disabled={!d.ready} onClick={onStart}>{t("year.start", { year: d.name })}</Button>
            </Step>
          </>
        );
      }}
    </Load>
  );
}

type Choice = { outcome: Outcome; section_id: number | null };

/** One section: what becomes of each student. Undecided rows are filled in, but nothing is saved until the button. */
function MoveSection({ sectionId, classes }: { sectionId: number; classes: Classes }) {
  const { t } = useTranslation();
  const reload = useReload();
  const [edits, setEdits] = useState<Record<number, Choice>>({});
  const path = { id: sectionId };
  const q = useQuery({ queryKey: ["admin", "move-up", sectionId], queryFn: () => get(school.GET("/api/v1/sections/{id}/move-up", { params: { path } })) });
  const save = useMutation({
    mutationFn: async (students: (Choice & { id: number })[]) => {
      for (let i = 0; i < students.length; i += AT_ONCE)
        await get(school.PUT("/api/v1/sections/{id}/move-up", { params: { path }, body: { students: students.slice(i, i + AT_ONCE) } }));
    },
    onSuccess: async () => {
      toast.success(t("app.saved"));
      await reload();
      setEdits({});
    },
  });
  const suggested = moveUpSuggestion(classes, sectionId);
  const own = classes.find((c) => c.sections.some((s) => s.id === sectionId));
  /** Going up is to another class, staying is in the same one */
  const places = (outcome: Outcome) =>
    classes.filter((c) => (outcome === "REPEATED") === (c === own)).flatMap((c) => c.sections.map((s) => ({ id: s.id, name: `${c.name}-${s.name}` })));
  const choose = (id: number, outcome: Outcome) => {
    const section_id = outcome === "REPEATED" ? sectionId : outcome === "PROMOTED" ? suggested.section_id : null;
    setEdits((old) => ({ ...old, [id]: { outcome, section_id } }));
  };

  return (
    <Load q={q}>
      {(d) => {
        if (!d.students.length) return <Empty title={t("year.noStudents")} />;
        const rows = d.students.map((s) => {
          const saved: Choice = { outcome: s.outcome as Outcome, section_id: s.to_section_id ?? null };
          const choice = edits[s.id] ?? (saved.outcome === "STUDYING" ? suggested : saved);
          return { s, choice, unsaved: choice.outcome !== saved.outcome || choice.section_id !== saved.section_id };
        });
        const unsaved = rows.filter((r) => r.unsaved).length;
        return (
          <form className="grid min-w-0 gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate(rows.map((r) => ({ id: r.s.id, ...r.choice }))); }}>
            {unsaved > 0 && <p role="status" className="font-semibold">{t("year.unsaved", { n: number(unsaved) })}</p>}
            <div className="overflow-hidden rounded-xl border">
              <Table>
                <TableHeader>
                  <TableRow className="bg-secondary hover:bg-secondary">
                    {["people.roll", "people.name", "people.studentId", "year.outcome", "year.newClass"].map((k) => <TableHead key={k} className="font-semibold">{t(k)}</TableHead>)}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map(({ s, choice, unsaved }) => (
                    <TableRow key={s.id}>
                      <TableCell className="tabular-nums">{s.roll_no}</TableCell>
                      <TableCell>
                        <span className="block font-semibold">{s.name}</span>
                        {unsaved && <Badge variant="outline">{t("year.notSaved")}</Badge>}
                      </TableCell>
                      <TableCell className="tabular-nums">{s.student_id}</TableCell>
                      <TableCell>
                        <NativeSelect aria-label={`${t("year.outcome")}: ${s.name}`} value={choice.outcome} onChange={(e) => choose(s.id, e.target.value as Outcome)}>
                          {OUTCOMES.map((o) => <NativeSelectOption key={o} value={o}>{t(`year.${o}`)}</NativeSelectOption>)}
                        </NativeSelect>
                      </TableCell>
                      <TableCell>
                        {(choice.outcome === "PROMOTED" || choice.outcome === "REPEATED") && (
                          <NativeSelect
                            aria-label={`${t("year.newClass")}: ${s.name}`} required value={choice.section_id ?? ""}
                            onChange={(e) => setEdits((old) => ({ ...old, [s.id]: { outcome: choice.outcome, section_id: Number(e.target.value) || null } }))}
                          >
                            <NativeSelectOption value="">{t("people.choose")}</NativeSelectOption>
                            {places(choice.outcome).map((p) => <NativeSelectOption key={p.id} value={p.id}>{p.name}</NativeSelectOption>)}
                          </NativeSelect>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <FormError error={save.error} />
            <Button type="submit" className="h-11 justify-self-start" disabled={save.isPending}>{save.isPending ? t("app.loading") : t("year.save")}</Button>
          </form>
        );
      }}
    </Load>
  );
}
