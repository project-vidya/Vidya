import { useMutation, useQuery } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { Heading } from "@/common/DataTable";
import { AreaField, SelectField } from "@/common/fields";
import { Note } from "@/common/modules";
import { Empty, FormError, Load } from "@/common/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelectOption } from "@/components/ui/native-select";
import { localName, number } from "@/i18n";
import { useMe, uses } from "./session";

// The syllabus: the chapters of each subject for each exam of a class. Plan and rules: docs/SYLLABUS.md

type Syllabus = Schema["ClassSyllabus"];
type Subject = Syllabus["subjects"][number];
const MAX = 60;

const chapterName = (c: { title: string; title_hi?: string | null }) => localName({ name: c.title, name_hi: c.title_hi });

export function SyllabusPage() {
  const { t } = useTranslation();
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const classes = useQuery({ queryKey: ["admin", "classes"], queryFn: () => get(school.GET("/api/v1/classes")) });
  const picked = Number(params.get("class")) || undefined;
  return (
    <div className="grid gap-5">
      <Heading title={t("syllabus.title")} text={t("syllabus.panelText")} />
      {!uses(me, "STUDY") && <Note>{t("modules.STUDY.off")}</Note>}
      <Load q={classes}>
        {(all) => all.length ? (
          <>
            <div className="max-w-xs">
              <SelectField label={t("syllabus.class")} value={picked ?? ""} onChange={(e) => setParams(e.target.value ? { class: e.target.value } : {})}>
                <NativeSelectOption value="">{t("syllabus.choose")}</NativeSelectOption>
                {all.map((c) => <NativeSelectOption key={c.id} value={c.id}>{c.name}</NativeSelectOption>)}
              </SelectField>
            </div>
            {picked && <OfClass key={picked} id={picked} />}
          </>
        ) : <Empty title={t("gradebookPanel.noClasses")} />}
      </Load>
    </div>
  );
}

function OfClass({ id }: { id: number }) {
  const { t } = useTranslation();
  const me = useMe();
  const page = useQuery({
    queryKey: ["admin", "syllabus", id],
    // Never from memory: the version has to be the newest
    gcTime: 0,
    queryFn: () => get(school.GET("/api/v1/classes/{id}/syllabus", { params: { path: { id } } })),
  });
  const [editing, setEditing] = useState<{ subject: Subject; exam: number | null } | null>(null);
  return (
    <Load q={page}>
      {(p) => {
        // The whole year always, also beside the exams: a list for it stays open to change or empty
        const lists = [{ id: null as number | null, name: t("syllabus.wholeYear") }, ...p.exams.map((e) => ({ id: e.id as number | null, name: localName(e) }))];
        const changes = p.may_change && uses(me, "STUDY");
        return (
          <div className="grid gap-4">
            <p className="text-muted-foreground">{p.class_name} · {p.year}</p>
            {!p.exams.length && <Note>{t("syllabus.noExams")}</Note>}
            {!p.subjects.length ? <Empty title={t("syllabus.noSubjects")} /> : (
              <ul className="grid gap-3 lg:grid-cols-2">
                {p.subjects.map((s) => (
                  <li key={s.subject_id} className="grid content-start gap-3 rounded-xl border p-4">
                    <p className="text-lg font-semibold break-words">
                      {localName(s)} {s.optional && <span className="text-sm font-normal text-muted-foreground">({t("syllabus.optional")})</span>}
                    </p>
                    {lists.map((l) => {
                      const has = s.lists.find((x) => (x.exam_id ?? null) === l.id)?.chapters ?? [];
                      return (
                        <div key={l.id ?? "year"} className="grid gap-1 border-t pt-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <b>{l.name}</b>
                            {changes && (
                              <Button variant="outline" className="h-11" onClick={() => setEditing({ subject: s, exam: l.id })}>
                                <Pencil aria-hidden /> {t("syllabus.edit")}
                              </Button>
                            )}
                          </div>
                          {has.length ? (
                            <ol className="list-decimal pl-6">
                              {has.map((c) => <li key={c.position} className="break-words">{chapterName(c)}</li>)}
                            </ol>
                          ) : <p className="text-muted-foreground">{t("syllabus.none")}</p>}
                        </div>
                      );
                    })}
                  </li>
                ))}
              </ul>
            )}
            <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
              <DialogContent className="max-h-[90vh] overflow-auto">
                {editing && (
                  <Edit
                    classId={id}
                    version={p.version}
                    subject={editing.subject}
                    exam={editing.exam}
                    examName={lists.find((l) => l.id === editing.exam)?.name ?? ""}
                    done={() => {
                      setEditing(null);
                      void page.refetch();
                    }}
                  />
                )}
              </DialogContent>
            </Dialog>
          </div>
        );
      }}
    </Load>
  );
}

const lines = (text: string) => text.split("\n").map((l) => l.trim());

function Edit({ classId, version, subject, exam, examName, done }: {
  classId: number; version: string; subject: Subject; exam: number | null; examName: string; done: () => void;
}) {
  const { t } = useTranslation();
  const now = subject.lists.find((x) => (x.exam_id ?? null) === exam)?.chapters ?? [];
  const [text, setText] = useState(now.map((c) => c.title).join("\n"));
  const [hindi, setHindi] = useState(now.map((c) => c.title_hi ?? "").join("\n"));
  const titles = lines(text).filter(Boolean);
  const m = useMutation({
    mutationFn: () => {
      // The Hindi lines go with the chapters in the same order, empty lines kept
      const all = lines(text);
      const his = lines(hindi);
      const chapters = all.flatMap((title, i) => (title ? [{ title, title_hi: his[i] || null }] : []));
      return get(school.PUT("/api/v1/classes/{id}/syllabus", { params: { path: { id: classId } }, body: { subject_id: subject.subject_id, exam_id: exam, chapters, version } }));
    },
    onSuccess: () => {
      toast.success(t("syllabus.saved"));
      done();
    },
  });
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!m.isPending) m.mutate();
  };
  return (
    <form className="grid gap-4" onSubmit={save}>
      <DialogHeader>
        <DialogTitle className="pr-8 break-words">{t("syllabus.editTitle", { subject: localName(subject), exam: examName })}</DialogTitle>
        <DialogDescription>{t("syllabus.chapters", { n: number(titles.length) })}</DialogDescription>
      </DialogHeader>
      <AreaField label={t("syllabus.lines")} help={t("syllabus.linesHelp")} rows={8} value={text} onChange={(e) => setText(e.target.value)} />
      <AreaField label={t("syllabus.linesHi")} help={t("syllabus.linesHiHelp")} rows={6} lang="hi" value={hindi} onChange={(e) => setHindi(e.target.value)} />
      {titles.length > MAX && <p role="alert" className="font-medium text-destructive">{t("error.too_many_chapters")}</p>}
      <FormError error={m.error} />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" className="h-11" onClick={done}>{t("app.cancel")}</Button>
        <Button type="submit" className="h-11" disabled={m.isPending || titles.length > MAX}>{m.isPending ? t("app.loading") : t("app.save")}</Button>
      </div>
    </form>
  );
}
