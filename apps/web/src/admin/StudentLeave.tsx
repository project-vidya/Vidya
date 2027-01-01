import { leaveDates, weekdayText, type LeaveStatus } from "@vidya/shared";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { Check, Plus, UserRoundPen, X } from "lucide-react";
import { useCallback, useRef, useState, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { DataTable, Heading, PAGE_SIZE, Pager, SearchBox, type Columns } from "@/common/DataTable";
import { AreaField, Field, SelectField } from "@/common/fields";
import { Empty, FormError, Load } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelectOption } from "@/components/ui/native-select";
import { localName, number, when } from "@/i18n";
import { Box } from "./Attendance";
import { may, orNothing, useMe, useReload, uses } from "./session";

// Leave of a student: parents ask in the app, the class teacher or the office answers. Plan and rules: docs/STUDENT_LEAVE.md

type Row = Schema["StudentLeaveRow"];
type Query = { status?: LeaveStatus; section_id?: number; student_id?: number; page?: number; size?: number };

const ANSWERED = ["APPROVED", "REFUSED", "CANCELLED"] as const;
const NOTE_MAX = 300;
const REASON_MAX = 500;
/** More than these nobody reads through: another letter finds the right one */
const FOUND = 8;

/** With the part off the office can still look at what is there. All queries begin with "student-leave" */
export const loadStudentLeaves = (off: boolean, query: Query) =>
  get(school.GET("/api/v1/student-leaves", { params: { query } })).catch(orNothing<Schema["StudentLeaves"]>(off, { rows: [], total: 0, waiting: 0 }));

const classOf = (r: Pick<Row, "class_name" | "section_name">) => `${r.class_name}-${r.section_name}`;

function LeaveBadge({ status }: { status: LeaveStatus }) {
  const { t } = useTranslation();
  return (
    <Badge variant={status === "PENDING" ? "default" : "outline"} className={status === "APPROVED" ? "h-7 border-black bg-black px-3 text-sm text-white" : "h-7 px-3 text-sm"}>
      {status === "APPROVED" && <Check aria-hidden />}
      {status === "REFUSED" && <X aria-hidden />}
      {t(`leave.status.${status}`)}
    </Badge>
  );
}

// ── The page ────────────────────────────────────────────────────────────────

export function StudentLeavePage() {
  const { t } = useTranslation();
  const me = useMe();
  const off = !uses(me, "ATTENDANCE");
  // Entering and cancelling are for whoever decides for the whole school, and sees all of it, as the server asks
  const office = !off && (["DECIDE_STUDENT_LEAVE", "SEE_STUDENT_LEAVE", "SEE_STUDENTS"] as const).every((p) => may(me, p, true));
  const [params, setParams] = useSearchParams();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [shown, setShown] = useState<Row | null>(null);
  const reload = useReload();
  // The class page and the page of the students lead here with one of these
  const section = Number(params.get("section")) || undefined;
  const student = Number(params.get("student")) || undefined;
  const filter = { section_id: section, student_id: student };
  const showAll = () => setParams((old) => {
    const next = new URLSearchParams(old);
    for (const k of ["section", "student", "page"]) next.delete(k);
    return next;
  }, { replace: true });

  const askEnter = () => {
    // One request, however often it is sent: a lost answer must not enter it twice
    const client_id = crypto.randomUUID();
    setAsk({
      title: t("leavePanel.enter"), text: t("studentLeave.enterText"), fields: <EnterFields />, yes: t("leavePanel.enterSave"), said: t("leavePanel.entered"),
      // Also after an error: when only the answer was lost, the leave stands in the list
      run: (f) => get(school.POST("/api/v1/student-leaves", {
        body: { client_id, student_id: Number(f.get("student")), from_date: f.get("from") as string, to_date: f.get("to") as string, reason: f.get("reason") as string },
      })).finally(() => void reload()),
    });
  };

  return (
    <>
      <Heading title={t("nav.studentLeave")} text={t("studentLeave.panelText")}>
        {office && <Button className="h-11" onClick={askEnter}><Plus aria-hidden /> {t("leavePanel.enter")}</Button>}
      </Heading>
      {off && <p className="rounded-xl bg-black p-5 text-white">{t("moduleOff.look")}</p>}
      {(section || student) && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border p-4">
          <p className="font-semibold">{t(student ? "studentLeave.onlyStudent" : "studentLeave.onlyClass")}</p>
          <Button variant="outline" className="h-11" onClick={showAll}>{t("studentLeave.showAll")}</Button>
        </div>
      )}
      {/* Another filter starts again on the first page */}
      <Requests key={`${section}-${student}`} off={off} filter={filter} onOpen={setShown} />
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
      <Dialog open={!!shown} onOpenChange={(o) => !o && setShown(null)}>
        <DialogContent>{shown && <One key={shown.id} row={shown} off={off} office={office} onClose={() => setShown(null)} />}</DialogContent>
      </Dialog>
    </>
  );
}

// ── The requests ────────────────────────────────────────────────────────────

function Requests({ off, filter, onOpen }: { off: boolean; filter: Query; onOpen: (r: Row) => void }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const status = ANSWERED.find((s) => s === params.get("status")) ?? "APPROVED";
  const page = Number(params.get("page")) || 1;
  const [waitingPage, setWaitingPage] = useState(1);
  const waiting = useStudentLeaves(off, { ...filter, status: "PENDING", page: waitingPage });
  const answered = useStudentLeaves(off, { ...filter, status, page });
  const set = (change: Record<string, string>) => setParams((old) => {
    const next = new URLSearchParams(old);
    if (!("page" in change)) next.delete("page");
    for (const [k, v] of Object.entries(change)) next.set(k, v);
    return next;
  }, { replace: true });
  return (
    <>
      <section className="grid min-w-0 gap-3">
        <h2 className="text-xl font-bold">{t("leavePanel.waiting")}{!!waiting.data?.total && <span className="tabular-nums"> ({number(waiting.data.total)})</span>}</h2>
        <Load q={waiting}>
          {(d) => d.rows.length || waitingPage > 1 ? (
            <List rows={d.rows} stale={waiting.isPlaceholderData} page={waitingPage} total={d.total} onPage={setWaitingPage} onOpen={onOpen} waits />
          ) : <Box><Empty title={t("studentLeave.noneWaiting")} text={off ? undefined : t("studentLeave.noneWaitingText")} /></Box>}
        </Load>
      </section>
      <section className="grid min-w-0 gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-xl font-bold">{t("leavePanel.answered")}</h2>
          <div className="w-full sm:w-60">
            <SelectField label={t("audit.field.status")} value={status} onChange={(e) => set({ status: e.target.value })}>
              {ANSWERED.map((s) => <NativeSelectOption key={s} value={s}>{t(`leave.status.${s}`)}</NativeSelectOption>)}
            </SelectField>
          </div>
        </div>
        <Load q={answered}>
          {(d) => d.rows.length || page > 1 ? (
            <List rows={d.rows} stale={answered.isPlaceholderData} page={page} total={d.total} onPage={(p) => set({ page: String(p) })} onOpen={onOpen} />
          ) : <Box><Empty title={t("leavePanel.noneAnswered")} /></Box>}
        </Load>
      </section>
    </>
  );
}

const useStudentLeaves = (off: boolean, query: Query) => {
  const all = { ...query, size: PAGE_SIZE };
  return useQuery({ queryKey: ["admin", "student-leave", "list", all, off], queryFn: () => loadStudentLeaves(off, all), placeholderData: keepPreviousData });
};

function List({ rows, stale, page, total, onPage, onOpen, waits }: {
  rows: Row[]; stale: boolean; page: number; total: number; onPage: (page: number) => void; onOpen: (r: Row) => void; waits?: boolean;
}) {
  const { t } = useTranslation();
  const columns: Columns<Row> = [
    {
      id: "name", header: t("people.name"),
      cell: ({ row: { original: l } }) => (
        <button className="min-h-11 max-w-64 min-w-36 text-left whitespace-normal" onClick={() => onOpen(l)} aria-label={t("leavePanel.open", { name: localName(l), dates: leaveDates(l) })}>
          <span className="block font-semibold break-words text-primary underline underline-offset-4">{localName(l)}</span>
          <span className="block text-sm text-muted-foreground tabular-nums">{l.admission_no}</span>
        </button>
      ),
    },
    {
      id: "class", header: t("people.class"),
      cell: ({ row: { original: l } }) => <span className="tabular-nums">{classOf(l)}{l.roll_no != null && <span className="block text-sm text-muted-foreground">{t("people.roll")} {l.roll_no}</span>}</span>,
    },
    {
      id: "when", header: t("calendarPanel.dates"),
      cell: ({ row: { original: l } }) => (
        <div className="tabular-nums">
          <b>{leaveDates(l)}</b>
          <p className="text-sm text-muted-foreground">{l.from_date === l.to_date ? weekdayText(l.from_date) : `${weekdayText(l.from_date)} - ${weekdayText(l.to_date)}`}</p>
        </div>
      ),
    },
    { id: "days", header: t("leavePanel.days"), cell: ({ row: { original: l } }) => <b className="tabular-nums">{number(l.days)}</b> },
    waits
      ? { id: "asked", header: t("leavePanel.askedAt"), cell: ({ row: { original: l } }) => <>{l.asked_by}<p className="text-sm text-muted-foreground tabular-nums">{when(l.created_at)}</p></> }
      : { id: "by", header: t("leavePanel.by"), cell: ({ row: { original: l } }) => <>{l.answered_by ?? "-"}</> },
    { id: "status", header: t("audit.field.status"), cell: ({ row: { original: l } }) => <LeaveBadge status={l.status} /> },
  ];
  return (
    <>
      <DataTable columns={columns} rows={rows} id={(l) => l.id} stale={stale} />
      <Pager page={page} total={total} onPage={onPage} />
    </>
  );
}

// ── One of them ─────────────────────────────────────────────────────────────

function One({ row: l, off, office, onClose }: { row: Row; off: boolean; office: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const reload = useReload();
  const [ask, setAsk] = useState<Ask | null>(null);
  const m = useMutation({
    mutationFn: ({ approve, note }: { approve: boolean; note: string }) =>
      get(school.PUT("/api/v1/student-leaves/{id}/decision", { params: { path: { id: l.id } }, body: { approve, note: note || null, version: l.version } })),
    onSuccess: (_, { approve }) => {
      toast.success(t(approve ? "leavePanel.approved" : "leavePanel.refused"));
      onClose();
    },
    // Also after an error: somebody else may have answered, or only the answer of the server was lost
    onSettled: () => reload(),
  });
  const askCancel = () => setAsk({
    title: t("leavePanel.cancelAsk", { name: localName(l) }), text: t("studentLeave.cancelText"),
    fields: <AreaField label={`${t("parents.reason")} *`} help={t("studentLeave.cancelHelp")} name="reason" maxLength={NOTE_MAX} required />,
    yes: t("leavePanel.cancel"), danger: true, said: t("leavePanel.cancelled"),
    run: (f) => get(school.PUT("/api/v1/student-leaves/{id}/cancel", { params: { path: { id: l.id } }, body: { reason: f.get("reason") as string, version: l.version } }))
      .finally(() => void reload()),
    done: onClose,
  });
  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-8 break-words">{localName(l)}</DialogTitle>
        <DialogDescription>{t("people.class")} {classOf(l)}{l.roll_no != null && `, ${t("people.roll")} ${l.roll_no}`}. {t("people.studentId")}: {l.admission_no}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <LeaveBadge status={l.status} />
        <p className="text-lg font-bold tabular-nums">{leaveDates(l)}</p>
        <p className="tabular-nums">{t("studentLeave.schoolDays", { n: number(l.days) })}</p>
        <p className="text-sm text-muted-foreground tabular-nums">{t("studentLeave.askedBy", { name: l.asked_by })}, {when(l.created_at)}</p>
      </div>
      <div className="min-w-0 rounded-xl border p-4">
        <h3 className="text-sm text-muted-foreground">{t("parents.reason")}</h3>
        <p className="break-words whitespace-pre-line">{l.reason}</p>
      </div>
      {(l.answered_by || l.note) && (
        <div className="min-w-0 rounded-xl border p-4 break-words">
          <p className="text-sm text-muted-foreground">{t(`leave.status.${l.status}`)}{l.answered_by && `: ${l.answered_by}`}</p>
          {l.note && <p className="whitespace-pre-line">{l.note}</p>}
        </div>
      )}
      <FormError error={m.error} />
      {l.may_decide && !off && <Decide busy={m.isPending} onDecide={(approve, note) => m.mutate({ approve, note })} />}
      {l.status === "PENDING" && !l.may_decide && !off && <p className="text-muted-foreground">{t("studentLeave.notYours")}</p>}
      {l.status === "APPROVED" && office && (
        <Button variant="outline" className="h-auto min-h-11 justify-self-start py-2 whitespace-normal" onClick={askCancel}>
          <X aria-hidden /> {t("leavePanel.cancel")}
        </Button>
      )}
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

/** One field for the note and two answers. Only a refusal needs the note. */
function Decide({ busy, onDecide }: { busy: boolean; onDecide: (approve: boolean, note: string) => void }) {
  const { t } = useTranslation();
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const refuse = () => {
    if (note.trim()) return onDecide(false, note.trim());
    setMissing(true);
    form.current?.querySelector("textarea")?.focus();
  };
  return (
    <form ref={form} className="grid gap-4" onSubmit={(e: SyntheticEvent) => { e.preventDefault(); if (!busy) onDecide(true, note.trim()); }}>
      <AreaField
        label={t("studentLeave.note")} help={t("studentLeave.noteHelp")} error={missing ? t("studentLeave.noteNeeded") : undefined} rows={2} maxLength={NOTE_MAX}
        value={note} onChange={(e) => { setNote(e.target.value); setMissing(false); }}
      />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" className="h-11" disabled={busy} onClick={refuse}><X aria-hidden /> {t("leavePanel.refuse")}</Button>
        <Button type="submit" className="h-11" disabled={busy}><Check aria-hidden /> {busy ? t("app.loading") : t("leavePanel.approve")}</Button>
      </div>
    </form>
  );
}

// ── Entered by the office ───────────────────────────────────────────────────

export type Student = Schema["Page_StudentRow"]["rows"][number];

/** First who it is, then the days and the reason. The form has `student`, `from`, `to` and `reason`. */
function EnterFields() {
  const { t } = useTranslation();
  const [student, setStudent] = useState<Student | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const days = { type: "date", required: true };
  return (
    <>
      {student ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
          <p className="min-w-0 break-words">
            <b className="text-base">{student.name}</b>
            <span className="block text-sm text-muted-foreground tabular-nums">{student.student_id}{student.class_name && `, ${t("people.class")} ${student.class_name}-${student.section_name}`}</span>
          </p>
          <input type="hidden" name="student" value={student.id} />
          <Button type="button" variant="outline" className="h-11" autoFocus onClick={() => setStudent(null)}><UserRoundPen aria-hidden /> {t("studentLeave.otherStudent")}</Button>
        </div>
      ) : <FindStudent onChoose={setStudent} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label={t("calendarPanel.from")} name="from" value={from} {...days}
          // Most leave is for one day: the last day goes along until it is another one
          onChange={(x) => { const next = x.target.value; if (to === from || to < next) setTo(next); setFrom(next); }}
        />
        <Field label={t("calendarPanel.to")} name="to" min={from || undefined} value={to} {...days} onChange={(x) => setTo(x.target.value)} />
      </div>
      <AreaField label={`${t("parents.reason")} *`} help={t("studentLeave.reasonHelp")} name="reason" maxLength={REASON_MAX} required />
    </>
  );
}

/** Still missing and no field of its own: the browser says so when the form is sent. */
const Missing = ({ text }: { text: string }) => (
  <input tabIndex={-1} aria-hidden className="pointer-events-none absolute bottom-0 left-6 size-px opacity-0" ref={(box) => box?.setCustomValidity(text)} />
);

export function FindStudent({ onChoose }: { onChoose: (s: Student) => void }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const q = useQuery({
    queryKey: ["admin", "student-leave", "find", search], queryFn: () => get(school.GET("/api/v1/students", { params: { query: { search, size: FOUND } } })), enabled: !!search,
  });
  const onSearch = useCallback((text: string) => setSearch(text), []);
  return (
    // Enter looks for somebody, it does not send the form
    <fieldset className="grid min-w-0 gap-2" onKeyDown={(e) => { if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") e.preventDefault(); }}>
      <legend className="mb-1.5 text-[15px] font-semibold">{t("studentLeave.who")}</legend>
      <div className="relative">
        <SearchBox label={t("studentLeave.search")} onSearch={onSearch} />
        <Missing text={t("studentLeave.chooseStudent")} />
      </div>
      {search && (
        <Load q={q}>
          {(d) => d.rows.length ? (
            <>
              {d.rows.map((s) => (
                <button key={s.id} type="button" className="min-h-11 rounded-lg border border-input p-3 text-left break-words transition-colors hover:border-black" onClick={() => onChoose(s)}>
                  <b>{s.name}</b> <span className="text-sm text-muted-foreground tabular-nums">{s.student_id}{s.class_name && `, ${s.class_name}-${s.section_name}`}</span>
                </button>
              ))}
              {d.total > d.rows.length && <p className="text-sm text-muted-foreground">{t("leavePanel.more", { n: number(d.total - d.rows.length) })}</p>}
            </>
          ) : <p>{t("people.none")}</p>}
        </Load>
      )}
    </fieldset>
  );
}
