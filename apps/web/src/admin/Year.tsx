import { moveUpSuggestion } from "@vidya/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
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
import { may, useMe, useReload } from "./session";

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
                  <Step title={t("year.step2")}>
                    {!next ? <p className="text-muted-foreground">{t("year.addFirst")}</p> : (
                      <Load q={classes}>
                        {(all) => {
                          const known = all.some((c) => c.sections.some((s) => s.id === sectionId));
                          return (
                            <>
                              <div className="max-w-sm">
                                <SelectField
                                  label={t("year.pick")} value={known ? sectionId : ""}
                                  onChange={(e) => setParams({ part: "year", section: e.target.value }, { replace: true })}
                                >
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
                    )}
                  </Step>
                  <Step title={t("year.step3")}>
                    {next && current.not_moved > 0 && <p className="text-muted-foreground">{t("error.students_not_moved")}</p>}
                    {!next && <p className="text-muted-foreground">{t("year.addFirst")}</p>}
                    <Button className="h-11 justify-self-start" disabled={!next || current.not_moved > 0} onClick={() => next && start(next)}>
                      {next ? t("year.start", { year: next.name }) : t("year.step3Button")}
                    </Button>
                  </Step>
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

function Step({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid min-w-0 gap-3 rounded-xl border p-4">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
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
