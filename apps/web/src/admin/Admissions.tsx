import { dayText } from "@vidya/shared";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { ClipboardCheck, DoorOpen, Pencil, Plus, Printer, UserPlus, UserX, Undo2 } from "lucide-react";
import { useState, type SyntheticEvent } from "react";
import { createPortal, flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { DataTable, Heading, PAGE_SIZE, Pager, type Columns } from "@/common/DataTable";
import { AreaField, Field, SelectField } from "@/common/fields";
import { Note } from "@/common/modules";
import { Passwords } from "@/common/NewPasswords";
import { Empty, FormError, Load } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelectOption } from "@/components/ui/native-select";
import { localName, number } from "@/i18n";
import { Box } from "./Attendance";
import { Paper, Slips } from "./CodeSlip";
import { Relation, StudentForm, today } from "./PersonForm";
import { may, orNothing, useMe, useReload, uses } from "./session";

// Admissions: a family asks, visits, fills the form, and the child is admitted. Plan and rules: docs/ADMISSIONS.md

type Row = Schema["EnquiryRow"];
type Stage = Schema["EnquiryStage"];
type View = "OPEN" | "ADMITTED" | "CLOSED";
type Query = { view?: View; stage?: Stage; page?: number; size?: number };

const VIEWS: View[] = ["OPEN", "ADMITTED", "CLOSED"];
const OPEN_STAGES: Stage[] = ["NEW", "VISITED", "FORM_FILLED"];
const SOURCES: Schema["EnquirySource"][] = ["VISIT", "PHONE", "WEBSITE", "REFERRED", "OTHER"];
const NOTES_MAX = 500;

/** With the part off the office can still read what is there. All queries begin with "admissions" */
export const loadEnquiries = (off: boolean, query: Query) =>
  get(school.GET("/api/v1/admissions", { params: { query } })).catch(orNothing<Schema["Enquiries"]>(off, { rows: [], total: 0, new: 0, open: 0, years: [] }));

function StageBadge({ stage }: { stage: Stage }) {
  const { t } = useTranslation();
  return <Badge variant={stage === "NEW" ? "default" : "outline"} className="h-7 px-3 text-sm">{t(`admissions.stage.${stage}`)}</Badge>;
}

export function AdmissionsPage() {
  const { t } = useTranslation();
  const me = useMe();
  const off = !uses(me, "ENQUIRIES");
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState<Row | "new" | null>(null);
  const [filling, setFilling] = useState<Row | null>(null);
  const [admitting, setAdmitting] = useState<Row | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const reload = useReload();
  const view = VIEWS.find((v) => v === params.get("view")) ?? "OPEN";
  const stage = OPEN_STAGES.find((s) => s === params.get("stage"));
  const page = Number(params.get("page")) || 1;
  const query = { view, stage: view === "OPEN" ? stage : undefined, page, size: PAGE_SIZE };
  const q = useQuery({ queryKey: ["admin", "admissions", "list", query, off], queryFn: () => loadEnquiries(off, query), placeholderData: keepPreviousData });
  const set = (change: Record<string, string>) => setParams((old) => {
    const next = new URLSearchParams(old);
    next.delete("page");
    for (const [k, v] of Object.entries(change)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    return next;
  }, { replace: true });
  const step = (r: Row, to: Schema["EnquiryStep"]) => get(school.PUT("/api/v1/admissions/{id}/stage", { params: { path: { id: r.id } }, body: { to } })).finally(() => void reload());
  const visited = (r: Row) => setAsk({
    title: t("admissions.visitedAsk", { name: r.name }), yes: t("admissions.next.NEW"), said: t("admissions.visitedSaid"), run: () => step(r, "VISITED"),
  });
  const close = (r: Row) => setAsk({
    title: t("admissions.closeAsk", { name: r.name }), text: t("admissions.closeText"), yes: t("admissions.close"), said: t("admissions.closed"), run: () => step(r, "CLOSED"),
  });
  const open = (r: Row) => setAsk({
    title: t("admissions.openAsk", { name: r.name }), yes: t("admissions.openAgain"), said: t("admissions.opened"), run: () => step(r, "OPEN"),
  });
  const act = {
    edit: setEditing, visited, fill: setFilling, admit: setAdmitting, close, open,
  };
  return (
    <>
      <Heading title={t("nav.admissions")} text={t("admissions.text")}>
        {!off && <Button className="h-11" onClick={() => setEditing("new")}><Plus aria-hidden /> {t("admissions.add")}</Button>}
      </Heading>
      {off && <p className="rounded-xl bg-black p-5 text-white">{t("moduleOff.look")}</p>}
      {!off && !uses(me, "ENROLMENT") && <Note>{t("modules.ENROLMENT.off")}</Note>}
      {!off && !uses(me, "ADMISSION_FORMS") && <Note>{t("modules.ADMISSION_FORMS.off")}</Note>}
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full sm:w-64">
          <SelectField label={t("admissions.show")} value={view} onChange={(e) => set({ view: e.target.value === "OPEN" ? "" : e.target.value, stage: "" })}>
            {VIEWS.map((v) => <NativeSelectOption key={v} value={v}>{t(`admissions.view.${v}`)}</NativeSelectOption>)}
          </SelectField>
        </div>
        {view === "OPEN" && (
          <div className="w-full sm:w-64">
            <SelectField label={t("admissions.stageLabel")} value={stage ?? ""} onChange={(e) => set({ stage: e.target.value })}>
              <NativeSelectOption value="">{t("app.all")}</NativeSelectOption>
              {OPEN_STAGES.map((s) => <NativeSelectOption key={s} value={s}>{t(`admissions.stage.${s}`)}</NativeSelectOption>)}
            </SelectField>
          </div>
        )}
      </div>
      <Load q={q}>
        {(d) => (
          <>
            {!off && view === "OPEN" && <p role="status" className="text-muted-foreground">{t("admissions.counts", { open: number(d.open), new: number(d.new) })}</p>}
            {d.rows.length || page > 1 ? (
              <>
                <List rows={d.rows} stale={q.isPlaceholderData} off={off} act={act} />
                <Pager page={page} total={d.total} onPage={(p) => setParams((old) => { const next = new URLSearchParams(old); next.set("page", String(p)); return next; }, { replace: true })} />
              </>
            ) : (
              <Box><Empty title={t(`admissions.none.${view}`)} text={view === "OPEN" && !off ? t("admissions.noneText") : undefined} /></Box>
            )}
            <Dialog open={editing != null} onOpenChange={(o) => !o && setEditing(null)}>
              <DialogContent className="max-h-[90vh] overflow-auto">
                {editing != null && <EnquiryForm row={editing === "new" ? undefined : editing} years={d.years} onDone={() => setEditing(null)} />}
              </DialogContent>
            </Dialog>
          </>
        )}
      </Load>
      <Dialog open={filling != null} onOpenChange={(o) => !o && setFilling(null)}>
        <DialogContent>{filling && <FormFilled row={filling} onDone={() => setFilling(null)} />}</DialogContent>
      </Dialog>
      {admitting && <Admit row={admitting} onClose={() => setAdmitting(null)} />}
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

type Acts = {
  edit: (r: Row) => void; visited: (r: Row) => void; fill: (r: Row) => void; admit: (r: Row) => void; close: (r: Row) => void; open: (r: Row) => void;
};

function List({ rows, stale, off, act }: { rows: Row[]; stale: boolean; off: boolean; act: Acts }) {
  const { t } = useTranslation();
  const me = useMe();
  const forms = uses(me, "ADMISSION_FORMS");
  const admits = uses(me, "ENROLMENT") && may(me, "CHANGE_STUDENTS", true);
  const columns: Columns<Row> = [
    {
      id: "name", header: t("admissions.child"),
      cell: ({ row: { original: r } }) => (
        <div className="max-w-64 min-w-36 whitespace-normal">
          <p className="font-semibold break-words">{localName(r)}</p>
          {r.student && <p className="text-sm text-muted-foreground tabular-nums">{t("people.studentId")} {r.student.admission_no}</p>}
        </div>
      ),
    },
    { id: "class", header: t("admissions.classWanted"), cell: ({ row: { original: r } }) => <span>{r.class_name}, {r.year_name}</span> },
    {
      id: "parent", header: t("people.parent"),
      cell: ({ row: { original: r } }) => (
        <div className="max-w-56 min-w-32 whitespace-normal">
          <p className="break-words">{r.parent_name}</p>
          <p className="text-sm text-muted-foreground tabular-nums">{r.phone}</p>
        </div>
      ),
    },
    { id: "when", header: t("admissions.asked"), cell: ({ row: { original: r } }) => <span className="tabular-nums">{dayText(r.enquired_on)}</span> },
    { id: "stage", header: t("admissions.stageLabel"), cell: ({ row: { original: r } }) => <StageBadge stage={r.stage} /> },
    {
      id: "do", header: "",
      cell: ({ row: { original: r } }) => {
        if (off) return null;
        const next = (() => {
          if (r.stage === "NEW") return <Button className="h-11" onClick={() => act.visited(r)}><DoorOpen aria-hidden /> {t("admissions.next.NEW")}</Button>;
          if (r.stage === "VISITED" && forms) return <Button className="h-11" onClick={() => act.fill(r)}><ClipboardCheck aria-hidden /> {t("admissions.next.VISITED")}</Button>;
          if ((r.stage === "FORM_FILLED" || (r.stage === "VISITED" && !forms)) && admits) return <Button className="h-11" onClick={() => act.admit(r)}><UserPlus aria-hidden /> {t("admissions.admit")}</Button>;
          return null;
        })();
        const name = <span className="sr-only"> {r.name}</span>;
        return (
          <div className="flex flex-wrap justify-end gap-2">
            {next}
            {r.stage === "FORM_FILLED" && forms && <Button variant="outline" className="h-11" onClick={() => act.fill(r)}><ClipboardCheck aria-hidden /> {t("admissions.formChange")}{name}</Button>}
            {r.stage !== "ADMITTED" && <Button variant="outline" className="h-11" onClick={() => act.edit(r)}><Pencil aria-hidden /> {t("app.change")}{name}</Button>}
            {OPEN_STAGES.includes(r.stage) && <Button variant="outline" className="h-11" onClick={() => act.close(r)}><UserX aria-hidden /> {t("admissions.close")}{name}</Button>}
            {r.stage === "CLOSED" && <Button variant="outline" className="h-11" onClick={() => act.open(r)}><Undo2 aria-hidden /> {t("admissions.openAgain")}{name}</Button>}
          </div>
        );
      },
    },
  ];
  return <DataTable columns={columns} rows={rows} id={(r) => r.id} stale={stale} />;
}

const text = (e: SyntheticEvent<HTMLFormElement>) => {
  e.preventDefault();
  const f = new FormData(e.currentTarget);
  return (k: string) => ((f.get(k) as string | null) ?? "").trim();
};

/** A new enquiry, or what is known about one. */
function EnquiryForm({ row, years, onDone }: { row?: Row; years: Schema["YearChoice"][]; onDone: () => void }) {
  const { t } = useTranslation();
  const reload = useReload();
  const classes = useQuery({ queryKey: ["admin", "classes"], queryFn: () => get(school.GET("/api/v1/classes")) });
  // The same enquiry sent again after a lost answer counts once
  const [clientId] = useState(() => crypto.randomUUID());
  const m = useMutation({
    mutationFn: (body: Schema["EnquiryForm"]) => row
      ? get(school.PUT("/api/v1/admissions/{id}", { params: { path: { id: row.id } }, body }))
      : get(school.POST("/api/v1/admissions", { body: { ...body, client_id: clientId } })),
    onSuccess: () => { toast.success(t("app.saved")); onDone(); },
    onSettled: () => void reload(),
  });
  const submit = (e: SyntheticEvent<HTMLFormElement>) => {
    const s = text(e);
    if (m.isPending) return;
    m.mutate({
      name: s("name"), name_hi: s("name_hi") || null, class_id: Number(s("class")), academic_year_id: Number(s("year")), parent_name: s("parent"),
      relation: s("relation") || null, phone: s("phone"), source: s("source") as Schema["EnquirySource"], notes: s("notes") || null,
    });
  };
  // A year that is over is no choice any more: the office chooses again, and the page says so
  const over = !!row && !years.some((y) => y.id === row.academic_year_id);
  const year = over ? undefined : (row?.academic_year_id ?? years[0]?.id);
  const must = (key: string) => `${t(key)} *`;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{row ? t("admissions.editTitle", { name: row.name }) : t("admissions.add")}</DialogTitle>
        <DialogDescription>{t("admissions.formText")}</DialogDescription>
      </DialogHeader>
      <Load q={classes}>
        {(all) => (
          <form onSubmit={submit} className="grid gap-4">
            <p className="text-sm text-muted-foreground">{t("people.mustFill")}</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={must("admissions.childName")} name="name" defaultValue={row?.name} maxLength={100} required />
              <Field label={t("people.nameHi")} name="name_hi" lang="hi" defaultValue={row?.name_hi ?? ""} maxLength={100} />
              <SelectField label={must("admissions.classWanted")} name="class" defaultValue={row?.class_id ?? ""} required>
                <NativeSelectOption value="">{t("people.choose")}</NativeSelectOption>
                {all.map((c) => <NativeSelectOption key={c.id} value={c.id}>{c.name}</NativeSelectOption>)}
              </SelectField>
              <SelectField label={must("admissions.year")} name="year" defaultValue={year ?? ""} required error={over ? t("admissions.yearOver", { year: row.year_name }) : undefined}>
                {over && <NativeSelectOption value="">{t("people.choose")}</NativeSelectOption>}
                {years.map((y) => <NativeSelectOption key={y.id} value={y.id}>{y.is_current ? t("admissions.thisYear", { year: y.name }) : t("admissions.nextYear", { year: y.name })}</NativeSelectOption>)}
              </SelectField>
              <Field label={must("people.parentName")} name="parent" defaultValue={row?.parent_name} maxLength={100} required />
              <Relation name="relation" value={row?.relation ?? ""} />
              <Field label={must("people.phone")} help={t("admissions.phoneHelp")} name="phone" type="tel" defaultValue={row?.phone} maxLength={16} required />
              <SelectField label={t("admissions.source")} name="source" defaultValue={row?.source ?? "VISIT"}>
                {SOURCES.map((s) => <NativeSelectOption key={s} value={s}>{t(`admissions.sources.${s}`)}</NativeSelectOption>)}
              </SelectField>
            </div>
            <AreaField label={t("admissions.notes")} help={t("admissions.notesHelp")} name="notes" rows={3} maxLength={NOTES_MAX} defaultValue={row?.notes ?? ""} />
            <FormError error={m.error} />
            <DialogFooter>
              <Button type="button" variant="outline" className="h-11" onClick={onDone}>{t("app.cancel")}</Button>
              <Button type="submit" className="h-11" disabled={m.isPending}>{m.isPending ? t("app.loading") : t("app.save")}</Button>
            </DialogFooter>
          </form>
        )}
      </Load>
    </>
  );
}

/** The step "form filled", with what the form says that the student form needs later. */
function FormFilled({ row, onDone }: { row: Row; onDone: () => void }) {
  const { t } = useTranslation();
  const reload = useReload();
  const m = useMutation({
    mutationFn: (body: Schema["AdmissionFormBody"]) => get(school.PUT("/api/v1/admissions/{id}/form", { params: { path: { id: row.id } }, body })),
    onSuccess: () => { toast.success(t("admissions.formSaid")); onDone(); },
    onSettled: () => void reload(),
  });
  const submit = (e: SyntheticEvent<HTMLFormElement>) => {
    const s = text(e);
    if (!m.isPending) m.mutate({ date_of_birth: s("dob") || null, gender: s("gender") || null, relation: s("relation") || null });
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("admissions.formTitle", { name: row.name })}</DialogTitle>
        <DialogDescription>{t("admissions.formFilledText")}</DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("people.dob")} name="dob" type="date" min="1990-01-01" max={today()} defaultValue={row.date_of_birth ?? ""} />
          <SelectField label={t("people.gender")} name="gender" defaultValue={row.gender ?? ""}>
            <NativeSelectOption value="">{t("people.choose")}</NativeSelectOption>
            {["FEMALE", "MALE", "OTHER"].map((g) => <NativeSelectOption key={g} value={g}>{t(`gender.${g}`)}</NativeSelectOption>)}
          </SelectField>
          <Relation name="relation" value={row.relation ?? ""} />
        </div>
        <FormError error={m.error} />
        <DialogFooter>
          <Button type="button" variant="outline" className="h-11" onClick={onDone}>{t("app.cancel")}</Button>
          <Button type="submit" className="h-11" disabled={m.isPending}>{m.isPending ? t("app.loading") : t("admissions.next.VISITED")}</Button>
        </DialogFooter>
      </form>
    </>
  );
}

/** The student form, filled from the enquiry and with the next admission no., then the code and the parent's first password. */
function Admit({ row, onClose }: { row: Row; onClose: () => void }) {
  const { t } = useTranslation();
  const [made, setMade] = useState<Schema["Saved"]>();
  const [sheet, setSheet] = useState<"list" | "slip">("list");
  const next = useQuery({ queryKey: ["admin", "admissions", "next-number"], gcTime: 0, queryFn: () => get(school.GET("/api/v1/admissions/next-number")) });
  const close = () => { setMade(undefined); onClose(); };
  const print = (what: "list" | "slip") => {
    flushSync(() => setSheet(what));
    window.print();
    setSheet("list");
  };
  const code = made?.code;
  return (
    <>
      {/* Passwords that arrive after the box was closed still show, until its button is pressed */}
      <Dialog open onOpenChange={(o) => !o && !made && close()} disablePointerDismissal>
        <DialogContent className="max-h-[90vh] overflow-auto" data-print={made && sheet === "list" ? "" : undefined} showCloseButton={!made}>
          {made ? (
            <>
              <p role="status" className="rounded-xl border-2 border-black p-4 font-semibold" data-noprint>
                {t("admissions.admitted", { name: code?.student.name ?? row.name, class: code?.student.class_name ? `${code.student.class_name}-${code.student.section_name}` : row.class_name })}
              </p>
              {code?.code && (
                <div data-noprint>
                  <Button variant="outline" className="h-11" onClick={() => print("slip")}><Printer aria-hidden /> {t("codes.printSlip")}</Button>
                </div>
              )}
              <Passwords list={made.logins} student={code} onClose={close} />
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>{t("admissions.admitTitle", { name: row.name })}</DialogTitle>
                <DialogDescription>{t("admissions.admitText", { year: row.year_name })}</DialogDescription>
              </DialogHeader>
              <Load q={next}>
                {(n) => (
                  <StudentForm
                    start={{
                      id: n.admission_no ?? "", name: row.name, name_hi: row.name_hi ?? "", class: row.class_name, dob: row.date_of_birth ?? "", gender: row.gender ?? "",
                      parent: row.parent_name, relation: row.relation ?? "", phone: row.phone,
                    }}
                    send={(body) => get(school.POST("/api/v1/admissions/{id}/admit", { params: { path: { id: row.id } }, body }))}
                    onCancel={close}
                    onSaved={setMade}
                  />
                )}
              </Load>
            </>
          )}
        </DialogContent>
      </Dialog>
      {code?.code && createPortal(<Paper>{sheet === "slip" && <Slips rows={[code]} />}</Paper>, document.body)}
    </>
  );
}

/** For the to-do list and the menu: new enquiries nobody has taken a step on. */
export const useNewEnquiries = (enabled: boolean) =>
  useQuery({ queryKey: ["admin", "admissions", "new"], queryFn: () => loadEnquiries(false, { view: "OPEN", size: 1 }), enabled });
