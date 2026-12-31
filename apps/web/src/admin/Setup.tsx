import { useMutation, useQuery } from "@tanstack/react-query";
import { BookOpen, Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { DataTable, Heading, type Columns } from "@/common/DataTable";
import { Field, SelectField } from "@/common/fields";
import { Empty, FormError, Load } from "@/common/states";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelectOption } from "@/components/ui/native-select";
import { localName, number } from "@/i18n";
import { cn } from "@/lib/utils";
import { ClassSubjects, useClassSubjects } from "./ClassSubjects";
import { LookPart } from "./Look";
import { may, useMe, useReload, uses } from "./session";
import { YearPart } from "./Year";

const PARTS = ["classes", "subjects", "year", "look"] as const;

export function SetupPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const me = useMe();
  // The same right as the page Plan: what holds for the whole school
  const parts = PARTS.filter((p) => p !== "look" || may(me, "CHANGE_PERMISSIONS"));
  const part = parts.find((p) => p === params.get("part")) ?? "classes";
  return (
    <>
      <Heading title={t("nav.setup")} />
      <Checklist />
      <nav aria-label={t("setup.parts")} className="flex flex-wrap gap-2">
        {parts.map((p) => (
          <Link
            key={p} to={`?part=${p}`} aria-current={p === part ? "page" : undefined}
            className="flex min-h-11 items-center rounded-lg border px-4 font-semibold aria-[current=page]:border-black aria-[current=page]:bg-black aria-[current=page]:text-white"
          >
            {t(`setup.${p}`)}
          </Link>
        ))}
      </nav>
      {part === "classes" ? <Classes /> : part === "subjects" ? <Subjects /> : part === "year" ? <YearPart /> : <LookPart />}
    </>
  );
}

// ── The checklist, in the order a school sets up ────────────────────────────

function Checklist() {
  const { t } = useTranslation();
  const me = useMe();
  const q = useQuery({ queryKey: ["admin", "setup-checklist"], queryFn: () => get(school.GET("/api/v1/setup/checklist")) });
  const of = (n: number, all: number, what: "classes" | "sections") => t(`office.checklist.of.${what}`, { n: number(n), all: number(all) });
  return (
    <section aria-labelledby="checklist" className="grid gap-3 rounded-xl border p-4">
      <h2 id="checklist" className="text-lg font-bold">{t("office.checklist.title")}</h2>
      <Load q={q}>
        {(c) => {
          const steps = [
            { key: "year", to: "?part=year", done: !!c.year, text: c.year ?? t("office.checklist.noYear") },
            { key: "classes", to: "?part=classes", done: c.sections > 0, text: t("office.checklist.classesText", { n: number(c.classes), sections: number(c.sections) }) },
            { key: "subjects", to: "?part=subjects", done: c.subjects > 0, text: t("office.checklist.subjectsText", { n: number(c.subjects) }) },
            { key: "classSubjects", to: "?part=classes", done: c.classes > 0 && c.classes_with_subjects === c.classes, text: of(c.classes_with_subjects, c.classes, "classes") },
            { key: "teachers", to: "?part=classes", done: c.sections > 0 && c.sections_with_teachers === c.sections, text: of(c.sections_with_teachers, c.sections, "sections") },
            ...(uses(me, "TIMETABLE") && may(me, "SEE_TIMETABLE")
              ? [{ key: "timetable", to: "/admin/timetable", done: c.sections > 0 && c.sections_with_lessons === c.sections, text: of(c.sections_with_lessons, c.sections, "sections") }]
              : []),
            { key: "students", to: may(me, "SEE_STUDENTS") ? "/admin/students" : may(me, "CHANGE_STUDENTS") ? "/admin/import" : undefined, done: c.students > 0, text: t("setup.studentsN", { n: number(c.students) }) },
          ];
          const next = steps.find((s) => !s.done)?.key;
          return (
            <ol className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {steps.map((s, i) => {
                const inside = (
                  <>
                    <span className={cn("grid size-8 shrink-0 place-items-center rounded-full border-2 font-bold tabular-nums", s.done ? "border-black bg-black text-white" : "border-black")}>
                      {s.done ? <><Check className="size-5" aria-hidden /><span className="sr-only">{t("office.checklist.done")}</span></> : number(i + 1)}
                    </span>
                    <span className="grid min-w-0">
                      <span className="font-semibold break-words">{t(`office.checklist.${s.key}`)}</span>
                      <span className="text-sm break-words text-muted-foreground">{s.text}</span>
                    </span>
                  </>
                );
                const box = cn("flex min-h-16 items-center gap-3 rounded-lg border p-3", s.key === next && "border-2 border-primary");
                return (
                  <li key={s.key} aria-current={s.key === next ? "step" : undefined}>
                    {s.to ? <Link to={s.to} className={cn(box, "hover:border-black")}>{inside}</Link> : <div className={box}>{inside}</div>}
                  </li>
                );
              })}
            </ol>
          );
        }}
      </Load>
    </section>
  );
}

function Classes() {
  const { t } = useTranslation();
  const changes = may(useMe(), "CHANGE_CLASSES");
  const reload = useReload();
  const [open, setOpen] = useState<number | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [subjectsOf, setSubjectsOf] = useState<number | null>(null);
  const q = useQuery({ queryKey: ["admin", "classes"], queryFn: () => get(school.GET("/api/v1/classes")) });
  const shown = q.data?.flatMap((c) => c.sections.map((s) => ({ c, s }))).find((x) => x.s.id === open);
  const done = () => void reload();
  const withSubjects = q.data?.find((c) => c.id === subjectsOf);

  const addClass = () => setAsk({
    title: t("setup.addClass"),
    fields: (
      <>
        <Field label={t("setup.className")} name="name" maxLength={40} required />
        <Field label={t("setup.sections")} help={t("setup.sectionsHelp")} name="sections" />
      </>
    ),
    run: (f) => get(school.POST("/api/v1/classes", {
      body: { name: f.get("name") as string, sections: (f.get("sections") as string).split(",").map((s) => s.trim()).filter(Boolean) },
    })),
    done,
  });
  const renameClass = (c: Schema["ClassRow"]) => setAsk({
    title: t("setup.renameClass"),
    fields: <Field label={t("setup.className")} name="name" defaultValue={c.name} maxLength={40} required />,
    run: (f) => get(school.PUT("/api/v1/classes/{id}", { params: { path: { id: c.id } }, body: { name: f.get("name") as string } })),
    done,
  });
  const addSection = (c: Schema["ClassRow"]) => setAsk({
    title: `${t("setup.addSection")}: ${t("people.class")} ${c.name}`,
    fields: <Field label={t("setup.sectionName")} name="name" maxLength={20} required />,
    run: (f) => get(school.POST("/api/v1/classes/{id}/sections", { params: { path: { id: c.id } }, body: { name: f.get("name") as string } })),
    done,
  });
  const deleteClass = (c: Schema["ClassRow"]) => setAsk({
    title: t("setup.deleteAsk", { name: `${t("people.class")} ${c.name}` }),
    text: t("setup.deleteText"), yes: t("setup.delete"), danger: true, said: t("setup.deleted"),
    run: () => get(school.DELETE("/api/v1/classes/{id}", { params: { path: { id: c.id } } })),
    done,
  });

  return (
    <>
      {changes && <Button className="h-11 justify-self-start" onClick={addClass}><Plus aria-hidden /> {t("setup.addClass")}</Button>}
      <Load q={q}>
        {(classes) => classes.length ? (
          <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {classes.map((c) => (
              <li key={c.id} className="grid min-w-0 content-start gap-3 rounded-xl border p-4">
                <div>
                  <h2 className="text-lg font-semibold break-words">{t("people.class")} {c.name}</h2>
                  <p className="text-muted-foreground">{t("setup.studentsN", { n: number(c.sections.reduce((n, s) => n + s.students, 0)) })}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {c.sections.map((s) => (
                    <button key={s.id} className="grid min-h-16 min-w-28 rounded-lg border border-input px-4 py-2 text-left hover:border-black" onClick={() => setOpen(s.id)}>
                      <span className="text-xl font-bold"><span className="sr-only">{t("people.section")} </span>{s.name}</span>
                      <span className="text-sm text-muted-foreground">{t("setup.studentsN", { n: number(s.students) })}</span>
                    </button>
                  ))}
                </div>
                <Button variant="outline" className="h-11 justify-self-start" onClick={() => setSubjectsOf(c.id)}><BookOpen aria-hidden /> {t("setup.subjects")}<span className="sr-only">, {t("people.class")} {c.name}</span></Button>
                {changes && (
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" className="h-11" onClick={() => addSection(c)}><Plus aria-hidden /> {t("setup.addSection")}</Button>
                    <Button variant="outline" className="h-11" onClick={() => renameClass(c)}><Pencil aria-hidden /> {t("setup.renameClass")}</Button>
                    {!c.sections.length && <Button variant="outline" className="h-11" onClick={() => deleteClass(c)}><Trash2 aria-hidden /> {t("setup.deleteClass")}</Button>}
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : <div className="rounded-xl border"><Empty title={t("setup.noClasses")} text={t("setup.noClassesText")} /></div>}
      </Load>
      <Dialog open={!!shown} onOpenChange={(o) => !o && setOpen(null)}>
        <DialogContent>
          {shown && (
            <>
              <DialogHeader>
                <DialogTitle>{t("people.class")} {shown.c.name}-{shown.s.name}</DialogTitle>
                <DialogDescription>{t("setup.studentsN", { n: number(shown.s.students) })}</DialogDescription>
              </DialogHeader>
              <Section
                key={shown.s.id} classId={shown.c.id} section={shown.s} changes={changes} onClose={() => setOpen(null)}
                onSubjects={() => { setOpen(null); setSubjectsOf(shown.c.id); }}
              />
            </>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={!!withSubjects} onOpenChange={(o) => !o && setSubjectsOf(null)}>
        <DialogContent>
          {withSubjects && (
            <>
              <DialogHeader>
                <DialogTitle>{t("setup.subjects")}: {t("people.class")} {withSubjects.name}</DialogTitle>
              </DialogHeader>
              <ClassSubjects key={withSubjects.id} classId={withSubjects.id} onClose={() => setSubjectsOf(null)} />
            </>
          )}
        </DialogContent>
      </Dialog>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

/** Every active teacher: the list of the server has pages of 100. */
async function allTeachers() {
  const rows: Schema["StaffRow"][] = [];
  for (let page = 1; ; page++) {
    const r = await get(school.GET("/api/v1/staff", { params: { query: { role: "TEACHER", size: 100, page } } }));
    rows.push(...r.rows);
    if (!r.rows.length || rows.length >= r.total) return rows.filter((x) => x.is_active);
  }
}

function Section({ classId, section, changes, onClose, onSubjects }: {
  classId: number;
  section: Schema["SectionRow"];
  changes: boolean;
  onClose: () => void;
  onSubjects: () => void;
}) {
  const { t } = useTranslation();
  const reload = useReload();
  const [ask, setAsk] = useState<Ask | null>(null);
  const path = { id: section.id };
  // Never from memory: saving would write old names back
  const q = useQuery({ queryKey: ["admin", "section-teachers", section.id], gcTime: 0, queryFn: () => get(school.GET("/api/v1/sections/{id}/teachers", { params: { path } })) });
  const teachers = useQuery({ queryKey: ["admin", "teachers"], queryFn: allTeachers, enabled: changes });
  const subjects = useClassSubjects(classId, undefined, changes);

  const rename = () => setAsk({
    title: t("setup.renameSection"),
    fields: <Field label={t("setup.sectionName")} name="name" defaultValue={section.name} maxLength={20} required />,
    run: (f) => get(school.PUT("/api/v1/sections/{id}", { params: { path }, body: { name: f.get("name") as string } })),
    done: () => void reload(),
  });
  const remove = () => setAsk({
    title: t("setup.deleteAsk", { name: `${t("people.section")} ${section.name}` }),
    text: t("setup.deleteText"), yes: t("setup.delete"), danger: true, said: t("setup.deleted"),
    run: () => get(school.DELETE("/api/v1/sections/{id}", { params: { path } })),
    done: () => { onClose(); void reload(); },
  });

  return (
    <>
      <Load q={q}>
        {(d) => !changes ? (
          <dl className="grid gap-2">
            <div><dt className="text-sm text-muted-foreground">{t("setup.classTeacher")}</dt><dd className="font-semibold">{d.class_teacher?.name ?? t("setup.nobody")}</dd></div>
            {d.subjects.map((s) => <div key={`${s.subject_id}-${s.user_id}`}><dt className="text-sm text-muted-foreground">{s.subject}</dt><dd className="font-semibold">{s.teacher}</dd></div>)}
          </dl>
        ) : (
          <Load q={teachers}>
            {(all) => <Load q={subjects}>{(list) => <Teachers sectionId={section.id} now={d} teachers={all} subjects={list} onDone={onClose} onSubjects={onSubjects} />}</Load>}
          </Load>
        )}
      </Load>
      {changes && (
        <div className="flex flex-wrap gap-2 border-t pt-4">
          <Button variant="outline" className="h-11" onClick={rename}><Pencil aria-hidden /> {t("setup.renameSection")}</Button>
          <Button variant="outline" className="h-11" onClick={remove}><Trash2 aria-hidden /> {t("setup.deleteSection")}</Button>
        </div>
      )}
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

function Teachers({ sectionId, now, teachers, subjects, onDone, onSubjects }: {
  sectionId: number;
  now: Schema["SectionTeachers"];
  teachers: Schema["StaffRow"][];
  /** Those of the class this year */
  subjects: Schema["ClassSubject"][];
  onDone: () => void;
  onSubjects: () => void;
}) {
  const { t } = useTranslation();
  const reload = useReload();
  const [head, setHead] = useState(String(now.class_teacher?.user_id ?? ""));
  const [left, setLeft] = useState(0);
  const me = useMe();
  const [rows, setRows] = useState(() => now.subjects.map((s, key) => ({ key, subject: String(s.subject_id), user: String(s.user_id) })));
  const m = useMutation({
    mutationFn: () => get(school.PUT("/api/v1/sections/{id}/teachers", {
      params: { path: { id: sectionId } },
      body: { class_teacher: Number(head) || null, subjects: rows.map((r) => ({ subject_id: Number(r.subject), user_id: Number(r.user) })) },
    })),
    onSuccess: ({ lessons_to_new_teacher: given, lessons_without_teacher: without }) => {
      const tell = uses(me, "TIMETABLE");
      toast.success(t("app.saved"), { description: tell && given ? t("setup.lessonsMoved", { n: number(given) }) : undefined });
      void reload();
      if (tell && without) setLeft(without);
      else onDone();
    },
  });
  if (left) return (
    <div className="grid gap-4">
      <p role="alert" className="rounded-xl bg-black p-5 text-white">{t("setup.lessonsLeft", { n: number(left) })}</p>
      <div className="flex flex-wrap gap-2">
        {may(me, "SEE_TIMETABLE") && <Link to={`/admin/timetable?section=${sectionId}`} state="opened" className={cn(buttonVariants(), "h-11")}>{t("setup.toTimetable")}</Link>}
        <Button type="button" variant="outline" className="h-11" onClick={onDone}>{t("app.close")}</Button>
      </div>
    </div>
  );
  // A teacher who is here now but blocked stays visible, so that saving cannot drop them unseen
  const people = new Map(teachers.map((x) => [x.user_id, x.name]));
  for (const x of now.subjects) if (!people.has(x.user_id)) people.set(x.user_id, x.teacher);
  if (now.class_teacher && !people.has(now.class_teacher.user_id)) people.set(now.class_teacher.user_id, now.class_teacher.name);
  const options = [...people].map(([id, name]) => <NativeSelectOption key={id} value={id}>{name}</NativeSelectOption>);
  const change = (key: number, value: { subject?: string; user?: string }) => setRows(rows.map((r) => (r.key === key ? { ...r, ...value } : r)));

  return (
    <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      {!people.size && <p className="font-semibold">{t("setup.noTeachers")}</p>}
      <SelectField label={t("setup.classTeacher")} value={head} onChange={(e) => setHead(e.target.value)}>
        <NativeSelectOption value="">{t("setup.nobody")}</NativeSelectOption>
        {options}
      </SelectField>
      <fieldset className="grid min-w-0 gap-3">
        <legend className="mb-2 font-semibold">{t("setup.subjectTeachers")}</legend>
        {!subjects.length && (
          <Empty title={t("setup.noClassSubjects")} text={t("setup.noClassSubjectsText")}>
            <Button type="button" variant="outline" className="mt-3 h-11" onClick={onSubjects}><BookOpen aria-hidden /> {t("setup.openClassSubjects")}</Button>
          </Empty>
        )}
        {rows.map((r, i) => (
          <div key={r.key} className="flex items-end gap-2 rounded-xl border p-3">
            <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
              <SelectField label={t("setup.subject")} value={r.subject} onChange={(e) => change(r.key, { subject: e.target.value })} required>
                <NativeSelectOption value="">{t("people.choose")}</NativeSelectOption>
                {subjects.map((s) => <NativeSelectOption key={s.subject_id} value={s.subject_id}>{localName(s)}</NativeSelectOption>)}
              </SelectField>
              <SelectField label={t("setup.teacher")} value={r.user} onChange={(e) => change(r.key, { user: e.target.value })} required>
                <NativeSelectOption value="">{t("people.choose")}</NativeSelectOption>
                {options}
              </SelectField>
            </div>
            <Button type="button" variant="outline" size="icon" className="size-11" aria-label={t("setup.removeRow", { n: i + 1 })} onClick={() => setRows(rows.filter((x) => x.key !== r.key))}>
              <X aria-hidden />
            </Button>
          </div>
        ))}
        <Button
          type="button" variant="outline" className="h-11 justify-self-start" disabled={!subjects.length || !people.size}
          onClick={() => setRows([...rows, { key: Math.max(-1, ...rows.map((r) => r.key)) + 1, subject: "", user: "" }])}
        >
          <Plus aria-hidden /> {t("setup.addRow")}
        </Button>
      </fieldset>
      <FormError error={m.error} />
      <Button type="submit" className="h-11" disabled={m.isPending}>{m.isPending ? t("app.loading") : t("setup.saveTeachers")}</Button>
    </form>
  );
}

type Subject = Schema["SubjectRow"];

function Subjects() {
  const { t } = useTranslation();
  const changes = may(useMe(), "CHANGE_CLASSES");
  const reload = useReload();
  const [ask, setAsk] = useState<Ask | null>(null);
  const q = useQuery({ queryKey: ["admin", "subjects"], queryFn: () => get(school.GET("/api/v1/subjects")) });
  const done = () => void reload();
  const save = (s?: Subject) => setAsk({
    title: s ? s.name : t("setup.addSubject"),
    fields: (
      <>
        <Field label={t("setup.subjectName")} name="name" defaultValue={s?.name} maxLength={80} required />
        <Field label={t("people.nameHi")} name="name_hi" lang="hi" defaultValue={s?.name_hi ?? ""} maxLength={80} />
        <Field label={t("setup.code")} name="code" defaultValue={s?.code ?? ""} maxLength={20} />
      </>
    ),
    run: (f) => {
      const body = { name: f.get("name") as string, name_hi: f.get("name_hi") as string, code: f.get("code") as string };
      return get(s ? school.PUT("/api/v1/subjects/{id}", { params: { path: { id: s.id } }, body }) : school.POST("/api/v1/subjects", { body }));
    },
    done,
  });
  const remove = (s: Subject) => setAsk({
    title: t("setup.deleteAsk", { name: s.name }),
    text: t("setup.deleteText"), yes: t("setup.delete"), danger: true, said: t("setup.deleted"),
    run: () => get(school.DELETE("/api/v1/subjects/{id}", { params: { path: { id: s.id } } })),
    done,
  });
  const columns: Columns<Subject> = [
    { id: "name", header: t("setup.subjectName"), cell: ({ row }) => <b>{row.original.name}</b> },
    { id: "name_hi", header: t("people.nameHi"), cell: ({ row }) => row.original.name_hi },
    { id: "code", header: t("setup.code"), cell: ({ row }) => row.original.code },
    ...(changes ? [{
      id: "do", header: "",
      cell: ({ row: { original: s } }) => (
        <div className="flex justify-end gap-2">
          <Button variant="outline" className="h-11" onClick={() => save(s)}><Pencil aria-hidden /> {t("app.change")}<span className="sr-only"> {s.name}</span></Button>
          <Button variant="outline" className="h-11" onClick={() => remove(s)}><Trash2 aria-hidden /> {t("setup.delete")}<span className="sr-only"> {s.name}</span></Button>
        </div>
      ),
    } satisfies Columns<Subject>[number]] : []),
  ];
  return (
    <>
      {changes && <Button className="h-11 justify-self-start" onClick={() => save()}><Plus aria-hidden /> {t("setup.addSubject")}</Button>}
      <Load q={q}>
        {(rows) => rows.length
          ? <DataTable columns={columns} rows={rows} id={(s) => s.id} />
          : <div className="rounded-xl border"><Empty title={t("setup.noSubjects")} text={t("setup.noSubjectsText")} /></div>}
      </Load>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}
