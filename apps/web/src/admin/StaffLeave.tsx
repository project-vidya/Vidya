import { addDays, aroundLeave, leaveDates, weekdayText, type LeaveStatus } from "@vidya/shared";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { Check, Plus, UserRoundPen, X } from "lucide-react";
import { useRef, useState, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { Failure, get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { DataTable, Heading, PAGE_SIZE, Pager, type Columns } from "@/common/DataTable";
import { AreaField, Choice, Field, SelectField } from "@/common/fields";
import { Note, today } from "@/common/modules";
import { Empty, FormError, Load } from "@/common/states";
import { Views } from "@/common/Views";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelectOption } from "@/components/ui/native-select";
import { localName, number, when } from "@/i18n";
import { Box } from "./Attendance";
import { EnterFields, readLeave } from "./LeaveForm";
import { LeaveTypes } from "./LeaveTypes";
import { loadLeaves, type LeaveRow } from "./leaves";
import { may, useMe, useReload, uses } from "./session";
import { WhoIsAway } from "./WhoIsAway";

type Detail = Schema["StaffLeaveDetail"];

const VIEWS = ["requests", "away", "types"] as const;
const ANSWERED = ["APPROVED", "REFUSED", "CANCELLED"] as const;
const NOTE_MAX = 300;
/** So many days ahead the server lets somebody choose who takes a lesson */
const SUBSTITUTES_AHEAD = 60;

/** The name of the kind of a leave, in the chosen language */
const kindOf = (l: Pick<LeaveRow, "type_name" | "type_name_hi">) => localName({ name: l.type_name, name_hi: l.type_name_hi });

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

export function StaffLeavePage() {
  const { t } = useTranslation();
  const me = useMe();
  const off = !uses(me, "STAFF_LEAVE");
  const decides = !off && may(me, "DECIDE_STAFF_LEAVE");
  const [params, setParams] = useSearchParams();
  const [ask, setAsk] = useState<Ask | null>(null);
  const reload = useReload();
  const views = VIEWS.filter((v) => v !== "types" || decides);
  const view = views.find((v) => v === params.get("view")) ?? "requests";
  const id = Number(params.get("id")) || undefined;
  /** The opened one stands in the address: the way back closes it, and the staff attendance can lead to it */
  const show = (next?: number) => setParams((old) => {
    const to = new URLSearchParams(old);
    if (next) to.set("id", String(next));
    else to.delete("id");
    return to;
  }, { replace: !next });

  const askEnter = () => {
    let made: number | undefined;
    setAsk({
      title: t("leavePanel.enter"), text: t("leavePanel.enterText"), fields: <EnterFields />, yes: t("leavePanel.enterSave"), said: t("leavePanel.entered"),
      // Also after an error: when only the answer was lost, the leave stands in the list
      run: async (f) => { made = (await get(school.POST("/api/v1/staff-leaves", { body: readLeave(f) })).finally(() => void reload())).id; },
      // There stands what comes next: who takes the lessons
      done: () => show(made),
    });
  };

  return (
    <>
      <Heading title={t("nav.staffLeave")}>
        {decides && <Button className="h-11" onClick={askEnter}><Plus aria-hidden /> {t("leavePanel.enter")}</Button>}
      </Heading>
      {off && <p className="rounded-xl bg-black p-5 text-white">{t("moduleOff.look")}</p>}
      <Views label={t("leavePanel.views")} now={view} of={views.map((v) => ({ view: v, text: t(`leavePanel.${v}`) }))} />
      {view === "types" ? <LeaveTypes /> : view === "away" ? <WhoIsAway off={off} onOpen={show} /> : <Requests off={off} onOpen={show} />}
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
      <Dialog open={!!id} onOpenChange={(o) => !o && show()}>
        <DialogContent>{id && <One key={id} id={id} off={off} onClose={() => show()} />}</DialogContent>
      </Dialog>
    </>
  );
}

// ── The requests ────────────────────────────────────────────────────────────

function Requests({ off, onOpen }: { off: boolean; onOpen: (id: number) => void }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const status = ANSWERED.find((s) => s === params.get("status")) ?? "APPROVED";
  const page = Number(params.get("page")) || 1;
  const [waitingPage, setWaitingPage] = useState(1);
  const waiting = useLeaves(off, "PENDING", waitingPage);
  const answered = useLeaves(off, status, page);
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
          ) : <Box><Empty title={t("leavePanel.noneWaiting")} text={off ? undefined : t("leavePanel.noneWaitingText")} /></Box>}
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

const useLeaves = (off: boolean, status: LeaveStatus, page: number) => {
  const query = { status, page, size: PAGE_SIZE };
  return useQuery({ queryKey: ["admin", "staff-leave", "list", query, off], queryFn: () => loadLeaves(off, query), placeholderData: keepPreviousData });
};

function List({ rows, stale, page, total, onPage, onOpen, waits }: {
  rows: LeaveRow[]; stale: boolean; page: number; total: number; onPage: (page: number) => void; onOpen: (id: number) => void; waits?: boolean;
}) {
  const { t } = useTranslation();
  const columns: Columns<LeaveRow> = [
    {
      id: "name", header: t("people.name"),
      cell: ({ row: { original: l } }) => (
        <button className="min-h-11 max-w-64 min-w-36 text-left whitespace-normal" onClick={() => onOpen(l.id)} aria-label={t("leavePanel.open", { name: l.name, dates: leaveDates(l) })}>
          <span className="block font-semibold break-words text-primary underline underline-offset-4">{l.name}</span>
          <span className="block text-sm text-muted-foreground"><span className="tabular-nums">{l.login_id}</span>{l.job_title && `, ${l.job_title}`}</span>
        </button>
      ),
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
    {
      id: "days", header: t("leavePanel.days"),
      cell: ({ row: { original: l } }) => <><b className="tabular-nums">{number(l.days)}</b>{l.half && <p className="text-sm">{t(`leave.half.${l.half}`)}</p>}</>,
    },
    { id: "kind", header: t("leave.kind"), cell: ({ row: { original: l } }) => <><p className="max-w-52 min-w-28 break-words whitespace-normal">{kindOf(l)}</p>{!l.is_paid && <p className="text-sm text-muted-foreground">{t("leave.unpaid")}</p>}</> },
    waits
      ? { id: "asked", header: t("leavePanel.askedAt"), cell: ({ row: { original: l } }) => <span className="tabular-nums">{when(l.created_at)}</span> }
      : { id: "by", header: t("leavePanel.by"), cell: ({ row: { original: l } }) => <>{l.decided_by}{l.decided_at && <p className="text-sm text-muted-foreground tabular-nums">{when(l.decided_at)}</p>}</> },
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

function One({ id, off, onClose }: { id: number; off: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const reload = useReload();
  const [ask, setAsk] = useState<Ask | null>(null);
  const q = useQuery({
    queryKey: ["admin", "staff-leave", "one", id], queryFn: () => get(school.GET("/api/v1/staff-leaves/{id}", { params: { path: { id } } })),
    // Somebody decides by what stands here: how many days are left, and who else is away
    staleTime: 0,
  });
  const m = useMutation({
    mutationFn: ({ approve, note, seen }: Schema["DecideLeave"]) => get(school.PUT("/api/v1/staff-leaves/{id}/decision", { params: { path: { id } }, body: { approve, note: note || null, seen } })),
    onSuccess: (_, { approve }) => {
      toast.success(t(approve ? "leavePanel.approved" : "leavePanel.refused"));
      // After an approval it can still be open who takes the lessons
      if (!approve || !q.data?.lessons) onClose();
    },
    // Also after an error: somebody else may have answered, or only the answer of the server was lost
    onSettled: () => reload(),
  });
  const askCancel = (d: Detail) => setAsk({
    title: t("leavePanel.cancelAsk", { name: d.name }), text: t("leavePanel.cancelText"),
    fields: (
      <>
        {severalDays(d) && <WhichDays d={d} />}
        <AreaField label={`${t("parents.reason")} *`} help={t("leavePanel.cancelHelp")} name="reason" maxLength={NOTE_MAX} required />
      </>
    ),
    // With several days these fit both answers
    yes: t(severalDays(d) ? "leavePanel.cancelYes" : "leavePanel.cancel"), danger: true, said: t(severalDays(d) ? "leavePanel.cancelledDays" : "leavePanel.cancelled"),
    run: (f) => get(school.PUT("/api/v1/staff-leaves/{id}/cancel", {
      params: { path: { id } }, body: { reason: f.get("reason") as string, from: (f.get("from") as string | null) || null },
    })).finally(() => void reload()),
  });
  const d = q.data;
  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-8 break-words">{d?.name ?? t("nav.staffLeave")}</DialogTitle>
        {d && <DialogDescription>{t("people.staffId")}: {d.login_id}{d.job_title && `, ${d.job_title}`}</DialogDescription>}
      </DialogHeader>
      <Load q={q}>
        {(d) => (
          <>
            <Facts d={d} />
            <FormError error={m.error} />
            {d.may_decide && !off && <Decide d={d} busy={m.isPending} onDecide={(approve, note) => m.mutate({ approve, note, seen: d.version })} />}
            {d.status === "APPROVED" && !off && <Lessons d={d} />}
            {d.status === "APPROVED" && d.may_cancel && !off && (
              <Button variant="outline" className="h-auto min-h-11 justify-self-start py-2 whitespace-normal" onClick={() => askCancel(d)}>
                <X aria-hidden /> {t(severalDays(d) ? "leavePanel.cancelMore" : "leavePanel.cancel")}
              </Button>
            )}
          </>
        )}
      </Load>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

const severalDays = (d: Detail) => d.from_date !== d.to_date;

/** The whole leave, or only the days from `from` on, such as for somebody who is back earlier. Without that choice the form has no `from`. */
function WhichDays({ d }: { d: Detail }) {
  const { t } = useTranslation();
  const [part, setPart] = useState(false);
  const [second, now] = [addDays(d.from_date, 1), today()];
  return (
    <>
      <fieldset className="grid min-w-0 gap-2">
        <legend className="mb-1.5 text-[15px] font-semibold">{t("leavePanel.cancelWhat")}</legend>
        <Choice name="part" checked={!part} onChange={() => setPart(false)}>{t("leavePanel.cancelWhole")}</Choice>
        <Choice name="part" checked={part} onChange={() => setPart(true)}>{t("leavePanel.cancelFrom")}</Choice>
      </fieldset>
      {part && (
        <Field
          label={`${t("leavePanel.cancelDay")} *`} help={t("leavePanel.cancelDayHelp")} name="from" type="date" required
          min={second} max={d.to_date} defaultValue={second <= now && now <= d.to_date ? now : undefined}
        />
      )}
    </>
  );
}

/** Everything somebody needs to know before the answer */
function Facts({ d }: { d: Detail }) {
  const { t } = useTranslation();
  const around = aroundLeave(d.balance, d);
  const line = (name: string, n: number, strong?: boolean) => (
    <div className="flex justify-between gap-4"><dt className={strong ? "font-semibold" : undefined}>{name}</dt><dd className={strong ? "font-bold tabular-nums" : "tabular-nums"}>{number(n)}</dd></div>
  );
  return (
    <>
      <div className="grid gap-2">
        <LeaveBadge status={d.status} />
        <p className="text-lg font-bold tabular-nums">{leaveDates(d)}{d.half && `, ${t(`leave.half.${d.half}`)}`}</p>
        <p>{kindOf(d)}{!d.is_paid && ` (${t("leave.unpaid")})`}, <b className="tabular-nums">{t("leave.days", { n: number(d.days) })}</b></p>
        <p className="text-sm text-muted-foreground tabular-nums">{t(d.by_office ? "leavePanel.enteredAt" : "leavePanel.askedOn", { at: when(d.created_at) })}</p>
      </div>
      <div className="min-w-0 rounded-xl border p-4">
        <h3 className="text-sm text-muted-foreground">{t("parents.reason")}</h3>
        <p className="break-words whitespace-pre-line">{d.reason}</p>
      </div>
      {d.decided_by && d.decided_at && (
        <div className="min-w-0 rounded-xl border p-4 break-words">
          <p className="text-sm text-muted-foreground tabular-nums">{t(`leave.status.${d.status}`)}: {d.decided_by}, {when(d.decided_at)}</p>
          {d.note && <p className="whitespace-pre-line">{d.note}</p>}
        </div>
      )}
      {d.status === "PENDING" && (
        <div className="grid gap-3 rounded-xl border p-4">
          {around ? (
            <dl className="grid gap-1">
              {line(t("leavePanel.leftNow"), around.before)}
              {line(t("leavePanel.leftAfter"), around.after, true)}
              {around.others > 0 && line(t("leavePanel.othersWait"), around.others)}
            </dl>
          ) : <p>{t("leave.noLimit")}</p>}
          {around && around.after < 0 && <Note>{t("leavePanel.tooMany")}</Note>}
          {!d.days && <Note>{t("error.leave_no_days")}</Note>}
          <p className="border-t pt-3">{t("leavePanel.alsoAway")}: <b>{d.away.length ? d.away.map((p) => p.name).join(", ") : t("leavePanel.nobody")}</b></p>
          {d.lessons != null && <p>{t("leavePanel.lessons")}: <b className="tabular-nums">{number(d.lessons)}</b></p>}
        </div>
      )}
    </>
  );
}

/** One field for the note and two answers. Only a refusal needs the note. */
function Decide({ d, busy, onDecide }: { d: Detail; busy: boolean; onDecide: (approve: boolean, note: string) => void }) {
  const { t } = useTranslation();
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  // The server would refuse these two
  const cannot = !d.days || (aroundLeave(d.balance, d)?.after ?? 0) < 0;
  const refuse = () => {
    if (note.trim()) return onDecide(false, note.trim());
    setMissing(true);
    form.current?.querySelector("textarea")?.focus();
  };
  return (
    <form ref={form} className="grid gap-4" onSubmit={(e: SyntheticEvent) => { e.preventDefault(); if (!busy && !cannot) onDecide(true, note.trim()); }}>
      <AreaField
        label={t("leavePanel.note")} help={t("leavePanel.noteHelp")} error={missing ? t("leavePanel.noteNeeded") : undefined} rows={2} maxLength={NOTE_MAX}
        value={note} onChange={(e) => { setNote(e.target.value); setMissing(false); }}
      />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" className="h-11" disabled={busy} onClick={refuse}><X aria-hidden /> {t("leavePanel.refuse")}</Button>
        <Button type="submit" className="h-11" disabled={busy || cannot}><Check aria-hidden /> {busy ? t("app.loading") : t("leavePanel.approve")}</Button>
      </div>
    </form>
  );
}

// ── Then somebody has to take the lessons ───────────────────────────────────

/** The first day on which this teacher misses a lesson. The timetable says it, with holidays and half days, so each day is asked until one has one. */
async function firstDay(d: Detail, first: string) {
  // Every weekday comes once in a week. Two of them, because the first can be holidays
  for (let on = first, i = 0; i < 14 && on <= d.to_date; i++, on = addDays(on, 1)) {
    const day = await get(school.GET("/api/v1/substitutes", { params: { query: { on } } }));
    if (day.lessons.some((l) => l.absent.user_id === d.user_id)) return on;
    if (on >= day.last_day) break;
  }
  return first;
}

function Lessons({ d }: { d: Detail }) {
  const { t } = useTranslation();
  const me = useMe();
  const go = useNavigate();
  const now = today();
  const first = d.from_date > now ? d.from_date : now;
  const m = useMutation({
    // Without an answer the page itself says what is wrong
    mutationFn: () => firstDay(d, first).catch((e: unknown) => { if (e instanceof Failure && e.code === "module_off") throw e; return first; }),
    onSuccess: (on) => void go(`/admin/substitutes?on=${on}`),
  });
  if (!d.lessons || d.to_date < now || !uses(me, "TIMETABLE")) return null;
  const tooEarly = first > addDays(now, SUBSTITUTES_AHEAD);
  return (
    <section className="grid gap-3 rounded-xl bg-black p-5 text-white">
      <div>
        <p className="text-lg font-bold">{t("leavePanel.lessons")}: {number(d.lessons)}</p>
        <p>{t(tooEarly ? "leavePanel.lessonsLater" : "leavePanel.lessonsText", { name: d.name })}</p>
      </div>
      {!tooEarly && may(me, "SEE_TIMETABLE") && (
        <Button className="h-auto min-h-11 justify-self-start py-2 whitespace-normal" disabled={m.isPending} onClick={() => m.mutate()}>
          <UserRoundPen aria-hidden /> {m.isPending ? t("app.loading") : t(may(me, "CHANGE_TIMETABLE") ? "leavePanel.pick" : "leavePanel.seeWho")}
        </Button>
      )}
    </section>
  );
}
