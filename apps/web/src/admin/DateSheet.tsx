import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { day } from "@/common/modules";
import { Empty, FormError } from "@/common/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { localName } from "@/i18n";
import { useReload } from "./session";

type Row = { id: number; exam_date: string; starts_at: string; ends_at: string };

/** The day and times of each subject of an exam. `sets`: may change them. */
export function DateSheet({ book, exam, sets }: { book: Schema["Gradebook"]; exam: Schema["Exam"]; sets: boolean }) {
  const { t } = useTranslation();
  const reload = useReload();
  const of = (p: Schema["ExamPart"]): Row => ({ id: p.id, exam_date: p.exam_date ?? "", starts_at: p.starts_at ?? "", ends_at: p.ends_at ?? "" });
  const [rows, setRows] = useState(() => exam.subjects.map(of));
  const before = new Map(exam.subjects.map((p) => [p.id, of(p)]));
  const changed = rows.filter((r) => JSON.stringify(r) !== JSON.stringify(before.get(r.id)));
  const set = (id: number, more: Partial<Row>) => setRows(rows.map((r) => (r.id === id ? { ...r, ...more } : r)));
  const save = useMutation({
    mutationFn: () => get(school.PUT("/api/v1/exams/{id}/date-sheet", {
      params: { path: { id: exam.id } },
      body: { days: changed.map((r) => ({ id: r.id, exam_date: r.exam_date || null, starts_at: r.starts_at || null, ends_at: r.ends_at || null })) },
    })),
    onSuccess: () => { toast.success(t("app.saved")); void reload(); },
  });
  const name = (p: Schema["ExamPart"]) => [localName({ name: p.subject, name_hi: p.subject_hi }), p.part].filter(Boolean).join(", ");
  // In the order of the days, those without a day last
  const ordered = [...exam.subjects].sort((a, b) => (a.exam_date ?? "9999").localeCompare(b.exam_date ?? "9999"));
  return (
    <div className="grid gap-4">
      <h2 className="text-xl font-bold">{t("gradebookPanel.dateSheetOf", { exam: localName(exam), name: book.class_name })}</h2>
      {exam.subjects.length ? (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-left">
            <thead className="bg-muted">
              <tr>
                <th className="px-3 py-2">{t("gradebookPanel.subject")}</th>
                <th className="px-3 py-2">{t("gradebookPanel.day")}</th>
                <th className="px-3 py-2">{t("gradebookPanel.fromTime")}</th>
                <th className="px-3 py-2">{t("gradebookPanel.toTime")}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {(sets ? exam.subjects : ordered).map((p) => {
                const r = rows.find((x) => x.id === p.id) ?? of(p);
                return (
                  <tr key={p.id}>
                    <td className="px-3 py-2 font-semibold">{name(p)}</td>
                    {sets ? (
                      <>
                        <td className="px-3 py-1"><Input type="date" aria-label={t("gradebookPanel.day")} className="h-11" value={r.exam_date} onChange={(e) => set(p.id, { exam_date: e.target.value })} /></td>
                        <td className="px-3 py-1"><Input type="time" aria-label={t("gradebookPanel.fromTime")} className="h-11" value={r.starts_at} onChange={(e) => set(p.id, { starts_at: e.target.value })} /></td>
                        <td className="px-3 py-1"><Input type="time" aria-label={t("gradebookPanel.toTime")} className="h-11" value={r.ends_at} onChange={(e) => set(p.id, { ends_at: e.target.value })} /></td>
                      </>
                    ) : (
                      <>
                        <td className="px-3 py-2">{p.exam_date ? day(p.exam_date) : "–"}</td>
                        <td className="px-3 py-2">{p.starts_at ?? "–"}</td>
                        <td className="px-3 py-2">{p.ends_at ?? "–"}</td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : <Empty title={t("gradebookPanel.noSubjects")} />}
      <FormError error={save.error} />
      {sets && <Button className="h-11 justify-self-start" disabled={!changed.length || save.isPending} onClick={() => save.mutate()}>{t("gradebookPanel.saveDates")}</Button>}
    </div>
  );
}
