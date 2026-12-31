import { cellKey, changedMarks, markText, sheetSteps, type Draft, type ExamMark } from "@vidya/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, Save, Upload } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Failure, get, logins, saveFile, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { AreaField } from "@/common/fields";
import { Note } from "@/common/modules";
import { FormError, Load } from "@/common/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { localName, number } from "@/i18n";
import { cn } from "@/lib/utils";
import { StateBadge } from "./Gradebook";
import { useReload } from "./session";

type Sheet = Schema["Sheet"];
type Place = { exam: number; section: number; subject: number };

export function MarksSheet(place: Place) {
  const sheet = useQuery({
    queryKey: ["admin", "gradebook-sheet", place.exam, place.section, place.subject],
    // Never from memory: saving would send an old version
    gcTime: 0,
    queryFn: () => get(school.GET("/api/v1/exams/{id}/sections/{section}/subjects/{subject}", { params: { path: { id: place.exam, section: place.section, subject: place.subject } } })),
  });
  return <Load q={sheet}>{(s) => <Entry key={s.version} sheet={s} place={place} reload={() => void sheet.refetch()} />}</Load>;
}

const stored = (s: Sheet) => {
  const all = new Map<string, ExamMark>();
  for (const st of s.students) for (const [part, m] of Object.entries(st.marks)) all.set(cellKey({ student_id: st.id, exam_subject_id: Number(part) }), m);
  return all;
};

function Entry({ sheet, place, reload }: { sheet: Sheet; place: Place; reload: () => void }) {
  const { t } = useTranslation();
  const reloadAll = useReload();
  const table = useRef<HTMLTableElement>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const before = stored(sheet);
  const [draft, setDraft] = useState<Draft>(() => new Map([...before].map(([k, m]) => [k, markText(m)])));
  const parts = new Map(sheet.parts.map((p) => [p.id, p]));
  const { marks, wrong } = changedMarks(draft, before, parts, sheet.grades);
  const correcting = !sheet.may_enter && sheet.may_correct;
  const writes = sheet.may_enter || correcting;
  const path = { params: { path: { id: place.exam, section: place.section, subject: place.subject } } };
  const done = () => { void reloadAll(); reload(); };
  const save = useMutation({
    mutationFn: (reason?: string) => get(school.PUT("/api/v1/exams/{id}/sections/{section}/subjects/{subject}", { ...path, body: { version: sheet.version, marks, reason } })),
    onSuccess: () => { toast.success(t("app.saved")); done(); },
  });
  const step = useMutation({
    mutationFn: (state: Schema["SheetState"]) => get(school.PUT("/api/v1/exams/{id}/sections/{section}/subjects/{subject}/state", { ...path, body: { state, version: sheet.version } })),
    onSuccess: () => { toast.success(t("app.saved")); done(); },
  });
  const steps = sheetSteps(sheet.state, sheet.may_enter, sheet.may_lock);
  const askReason = () => setAsk({
    title: t("gradebookPanel.correctTitle"),
    text: t("gradebookPanel.correctText"),
    fields: <AreaField name="reason" label={t("gradebookPanel.reason")} maxLength={300} required />,
    yes: t("gradebookPanel.correct"),
    run: (form) => save.mutateAsync(String(form.get("reason") ?? "")),
    said: t("app.saved"),
  });
  /** Enter goes down a row, as on paper */
  const down = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const all = [...(table.current?.querySelectorAll<HTMLElement>("[data-cell]") ?? [])];
    const at = all.indexOf(e.currentTarget);
    const columns = sheet.parts.length;
    all[at + columns]?.focus();
  };
  const set = (key: string, value: string) => setDraft(new Map(draft).set(key, value));
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-xl font-bold">{localName({ name: sheet.subject, name_hi: sheet.subject_hi })}</h2>
        <StateBadge state={sheet.state} />
      </div>
      {sheet.closed && <Note>{t("gradebookPanel.closed")}</Note>}
      {!sheet.closed && sheet.state !== "OPEN" && <Note>{t(`gradebookPanel.stateText.${sheet.state}`)}</Note>}
      {sheet.may_enter && <p className="text-muted-foreground">{t("gradebookPanel.howToEnter")}</p>}
      {sheet.students.length ? (
        <div className="overflow-x-auto rounded-xl border">
          <table ref={table} className="w-full text-left">
            <thead className="bg-muted">
              <tr>
                <th className="px-3 py-2">{t("gradebookPanel.roll")}</th>
                <th className="px-3 py-2">{t("gradebookPanel.student")}</th>
                {sheet.parts.map((p) => (
                  <th key={p.id} className="px-3 py-2">
                    {p.part || t("gradebookPanel.marks")}
                    <span className="block text-sm font-normal text-muted-foreground">
                      {p.max_marks === null || p.max_marks === undefined ? t("gradebookPanel.gradeOnly") : t("gradebookPanel.outOf", { n: number(p.max_marks) })}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {sheet.students.map((s) => (
                <tr key={s.id}>
                  <td className="px-3 py-2">{s.roll_no ?? ""}</td>
                  <td className="px-3 py-2">{localName(s)} <span className="text-muted-foreground">({s.student_id})</span></td>
                  {sheet.parts.map((p) => {
                    const key = cellKey({ student_id: s.id, exam_subject_id: p.id });
                    const value = draft.get(key) ?? "";
                    const label = `${localName(s)}, ${p.part || t("gradebookPanel.marks")}`;
                    if (!writes) return <td key={p.id} className="px-3 py-2 font-semibold">{value}</td>;
                    const graded = p.max_marks === null || p.max_marks === undefined;
                    return (
                      <td key={p.id} className="px-3 py-1">
                        {graded ? (
                          <NativeSelect data-cell aria-label={label} value={value} onKeyDown={down} onChange={(e) => set(key, e.target.value)}>
                            <NativeSelectOption value="">–</NativeSelectOption>
                            {sheet.grades.map((g) => <NativeSelectOption key={g} value={g}>{g}</NativeSelectOption>)}
                            <NativeSelectOption value="AB">{t("gradebookPanel.absent")}</NativeSelectOption>
                            <NativeSelectOption value="EX">{t("gradebookPanel.excused")}</NativeSelectOption>
                          </NativeSelect>
                        ) : (
                          <Input data-cell aria-label={label} inputMode="decimal" className={cn("h-11 w-24", wrong.includes(key) && "border-destructive")}
                            aria-invalid={wrong.includes(key) || undefined} value={value} onKeyDown={down} onChange={(e) => set(key, e.target.value)} />
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="text-muted-foreground">{t("gradebookPanel.noStudents")}</p>}
      {wrong.length > 0 && <p role="alert" className="font-medium text-destructive">{t("gradebookPanel.wrong", { n: wrong.length })}</p>}
      <FormError error={save.error ?? step.error} />
      {save.error instanceof Failure && save.error.code === "marks_changed" && <Button variant="outline" className="h-11 justify-self-start" onClick={reload}>{t("gradebookPanel.loadAgain")}</Button>}
      <div className="flex flex-wrap gap-3">
        {writes && (
          <Button className="h-11" disabled={!marks.length || wrong.length > 0 || save.isPending} onClick={() => (correcting ? askReason() : save.mutate(undefined))}>
            <Save aria-hidden /> {t(correcting ? "gradebookPanel.correct" : "gradebookPanel.save", { n: marks.length })}
          </Button>
        )}
        {steps.map((s) => (
          <Button key={s} variant="outline" className="h-11" disabled={marks.length > 0 || step.isPending} onClick={() => step.mutate(s)}>
            {t(`gradebookPanel.step.${sheet.state}_${s}`)}
          </Button>
        ))}
      </div>
      {steps.length > 0 && marks.length > 0 && <p className="text-muted-foreground">{t("gradebookPanel.saveFirst")}</p>}
      {sheet.may_enter && <FromExcel place={place} onDone={done} />}
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </div>
  );
}

// ── From Excel ──────────────────────────────────────────────────────────────

function FromExcel({ place, onDone }: { place: Place; onDone: () => void }) {
  const { t } = useTranslation();
  const file = useRef<HTMLInputElement>(null);
  const template = useMutation({
    mutationFn: async () => {
      const r = await logins.admin.fetch(new Request("/api/v1/imports/marks/template"));
      if (!r.ok) throw new Failure("unknown");
      saveFile(await r.blob(), "marks.xlsx");
    },
  });
  const upload = useMutation({
    mutationFn: (f: File) => {
      const form = new FormData();
      form.set("file", f);
      const query = { save: true, exam: place.exam, section: place.section, subject: place.subject };
      return get(school.POST("/api/v1/imports/marks", { params: { query }, body: { file: "" }, bodySerializer: () => form }));
    },
    onSuccess: (r) => {
      if (r.saved) {
        toast.success(t("app.saved"));
        onDone();
      }
    },
  });
  const r = upload.data;
  return (
    <section className="grid gap-3 rounded-xl border p-4">
      <h3 className="font-semibold">{t("gradebookPanel.excel")}</h3>
      <p className="text-muted-foreground">{t("gradebookPanel.excelText")}</p>
      <div className="flex flex-wrap gap-3">
        <Button variant="outline" className="h-11" disabled={template.isPending} onClick={() => template.mutate()}><Download aria-hidden /> {t("gradebookPanel.template")}</Button>
        <Button variant="outline" className="h-11" disabled={upload.isPending} onClick={() => file.current?.click()}><Upload aria-hidden /> {t("gradebookPanel.upload")}</Button>
        <input ref={file} type="file" accept=".xlsx" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ""; }} />
      </div>
      <FormError error={template.error ?? upload.error} />
      {r && !r.saved && (
        <ul role="alert" className="grid gap-1 text-destructive">
          {r.errors.map((e) => <li key={`${e.row}-${e.column}`}>{t("gradebookPanel.excelError", { row: e.row, column: e.column, value: e.value, error: t(`error.${e.code}`) })}</li>)}
        </ul>
      )}
    </section>
  );
}
