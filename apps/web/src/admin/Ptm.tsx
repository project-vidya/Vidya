import { PTM_CLOCK, SLOT_MINUTES, classLabel, keepClientId, slotCount } from "@vidya/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CalendarPlus, Users, X } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { DataTable, Heading, type Columns } from "@/common/DataTable";
import { AreaField, Choice, Field, SelectField } from "@/common/fields";
import { Note, day } from "@/common/modules";
import { Empty, FormError, Load } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelectOption } from "@/components/ui/native-select";
import { localName, number } from "@/i18n";
import { orNothing, useMe, uses } from "./session";

// Parent-teacher meetings: how PTM works in this school, the day of the whole school or the PTM of each class, and the times
// parents booked. Plan and rules: docs/PTM.md

type Overview = Schema["PtmOverview"];
type Row = Schema["PtmRow"];
type Mode = Schema["PtmMode"];
type Booked = Schema["BookedTime"];
type NewPtm = Omit<Schema["NewPtm"], "client_id">;

const ROOM_MAX = 60;
/** The first day a PTM can be on: today, or the first day of a year that has not started. */
const first = (o: Overview) => (o.year_starts > o.today ? o.year_starts : o.today);
const NOTE_MAX = 300;

/** With the part off the office can still read what is there. All queries begin with "ptm" */
export const loadPtm = (off: boolean) =>
  get(school.GET("/api/v1/ptm", { params: { query: {} } })).catch(
    orNothing<Overview>(off, { mode: "SCHOOL", today: "", year_starts: "", year_ends: "", may_set_school: false, ptms: [], classes: [] }),
  );

export function PtmPage() {
  const { t } = useTranslation();
  const me = useMe();
  const off = !uses(me, "PTM");
  const q = useQuery({ queryKey: ["admin", "ptm", "overview", off], queryFn: () => loadPtm(off) });
  const [form, setForm] = useState<Schema["SectionName"] | "SCHOOL" | null>(null);
  const [shown, setShown] = useState<number | null>(null);
  return (
    <div className="grid gap-6">
      <Heading title={t("nav.ptm")} text={t("ptm.panelText")} />
      {off && <Note>{t("moduleOff.look")}</Note>}
      <Load q={q}>
        {(o) => (
          <>
            <How o={o} off={off} reload={() => void q.refetch()} />
            {!off && o.mode === "SCHOOL" && o.may_set_school && (
              <div>
                <Button className="h-11" onClick={() => setForm("SCHOOL")}><CalendarPlus aria-hidden /> {t("ptm.newDay")}</Button>
              </div>
            )}
            {o.mode === "CLASS" && <Classes o={o} off={off} onSetUp={setForm} onOpen={setShown} />}
            <section className="grid gap-3">
              <h2 className="text-xl font-semibold">{t("ptm.list")}</h2>
              {o.ptms.length ? <List rows={o.ptms} onOpen={(r) => setShown(r.id)} /> : <Empty title={t("ptm.none")} />}
            </section>
            <Dialog open={!!form} onOpenChange={(open) => !open && setForm(null)}>
              <DialogContent className="max-h-[90vh] overflow-auto">
                {form && <SetUp key={form === "SCHOOL" ? "school" : form.section_id} o={o} section={form === "SCHOOL" ? null : form} done={() => { setForm(null); void q.refetch(); }} />}
              </DialogContent>
            </Dialog>
            <Dialog open={shown != null} onOpenChange={(open) => !open && setShown(null)}>
              <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-2xl">
                {shown != null && <One key={shown} id={shown} off={off} done={() => { setShown(null); void q.refetch(); }} />}
              </DialogContent>
            </Dialog>
          </>
        )}
      </Load>
    </div>
  );
}

// ---- How PTM works

function How({ o, off, reload }: { o: Overview; off: boolean; reload: () => void }) {
  const { t } = useTranslation();
  const [ask, setAsk] = useState<Ask | null>(null);
  const modes: Mode[] = ["SCHOOL", "CLASS"];
  const text = (m: Mode) => (m === "SCHOOL" ? ["ptm.modeSchool", "ptm.modeSchoolText"] : ["ptm.modeClass", "ptm.modeClassText"]) as [string, string];
  const change = (mode: Mode) => setAsk({
    title: t("ptm.modeAsk"),
    text: t("ptm.modeAskText"),
    yes: t("ptm.change"),
    run: () => get(school.PUT("/api/v1/ptm/mode", { body: { mode } })),
    done: reload,
  });
  const can = o.may_set_school && !off;
  return (
    <section className="grid gap-3 rounded-xl border p-5">
      <h2 className="text-xl font-semibold">{t("ptm.how")}</h2>
      <div className="grid gap-3 lg:grid-cols-2" role="radiogroup" aria-label={t("ptm.how")}>
        {modes.map((m) => (
          <Choice key={m} name="ptm-mode" checked={o.mode === m} disabled={!can && o.mode !== m} onChange={() => can && o.mode !== m && change(m)}>
            <b className="block">{t(text(m)[0])}</b>
            <span className="block text-sm text-muted-foreground">{t(text(m)[1])}</span>
          </Choice>
        ))}
      </div>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </section>
  );
}

// ---- The PTM of each class

function Classes({ o, off, onSetUp, onOpen }: { o: Overview; off: boolean; onSetUp: (s: Schema["SectionName"]) => void; onOpen: (id: number) => void }) {
  const { t } = useTranslation();
  const rows = o.classes;
  const byId = new Map(o.ptms.map((p) => [p.id, p]));
  const columns: Columns<Schema["PtmClass"]> = [
    { id: "class", header: t("ptm.class"), cell: ({ row: { original: c } }) => <b className="tabular-nums">{classLabel(c.section)}</b> },
    { id: "teacher", header: t("ptm.classTeacher"), cell: ({ row: { original: c } }) => c.class_teacher ?? <span className="text-muted-foreground">{t("ptm.noTeacher")}</span> },
    {
      id: "next", header: t("ptm.next"),
      cell: ({ row: { original: c } }) => {
        const p = c.next != null ? byId.get(c.next) : undefined;
        if (!p) return <span className="text-muted-foreground">{t("ptm.notSet")}</span>;
        return (
          <button className="min-h-11 text-left text-primary underline underline-offset-4" onClick={() => onOpen(p.id)}>
            <span className="tabular-nums">{day(p.on_date)}, {t("ptm.times", { from: p.starts_at, to: p.ends_at })}</span>
            {!p.section && <span className="block text-sm text-muted-foreground">{t("ptm.wholeSchool")}</span>}
          </button>
        );
      },
    },
    {
      id: "set", header: "",
      cell: ({ row: { original: c } }) => c.may_set_up && !off && <Button variant="outline" className="h-11" onClick={() => onSetUp(c.section)}><CalendarPlus aria-hidden /> {t("ptm.newClass", { label: classLabel(c.section) })}</Button>,
    },
  ];
  return (
    <section className="grid gap-3">
      <h2 className="text-xl font-semibold">{t("ptm.classes")}</h2>
      {rows.length ? <DataTable columns={columns} rows={rows} id={(c) => c.section.section_id} /> : <Empty title={t("gradebookPanel.noClasses")} />}
    </section>
  );
}

// ---- The list

function StateBadge({ r }: { r: Pick<Row, "state" | "over"> }) {
  const { t } = useTranslation();
  if (r.state === "CANCELLED") return <Badge variant="outline" className="h-7 px-3 text-sm">{t("ptm.cancelled")}</Badge>;
  if (r.over) return <Badge variant="outline" className="h-7 px-3 text-sm">{t("ptm.over")}</Badge>;
  return null;
}

function Booking({ r }: { r: Row }) {
  const { t } = useTranslation();
  if (r.slot_minutes == null) return <>{t("ptm.noBooking")}</>;
  return <span className="tabular-nums">{t("ptm.slotsLine", { minutes: number(r.slot_minutes), n: number(r.booked), of: number(r.slots) })}</span>;
}

function List({ rows, onOpen }: { rows: Row[]; onOpen: (r: Row) => void }) {
  const { t } = useTranslation();
  const columns: Columns<Row> = [
    {
      id: "day", header: t("ptm.day"),
      cell: ({ row: { original: r } }) => (
        <button className="min-h-11 text-left" onClick={() => onOpen(r)} aria-label={t("ptm.open")}>
          <span className="block font-semibold text-primary underline underline-offset-4 tabular-nums">{day(r.on_date)}</span>
          <span className="block text-sm text-muted-foreground tabular-nums">{t("ptm.times", { from: r.starts_at, to: r.ends_at })}</span>
        </button>
      ),
    },
    { id: "for", header: t("ptm.class"), cell: ({ row: { original: r } }) => (r.section ? classLabel(r.section) : t("ptm.wholeSchool")) },
    { id: "booking", header: t("ptm.booked"), cell: ({ row: { original: r } }) => <Booking r={r} /> },
    { id: "by", header: "", cell: ({ row: { original: r } }) => <span className="text-sm text-muted-foreground">{t("ptm.setBy", { name: r.by })}</span> },
    { id: "state", header: "", cell: ({ row: { original: r } }) => <StateBadge r={r} /> },
  ];
  return <DataTable columns={columns} rows={rows} id={(r) => r.id} />;
}

// ---- One PTM with its booked times

function One({ id, off, done }: { id: number; off: boolean; done: () => void }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["admin", "ptm", "one", id], queryFn: () => get(school.GET("/api/v1/ptm/{id}", { params: { path: { id } } })) });
  const [ask, setAsk] = useState<Ask | null>(null);
  const columns: Columns<Booked> = [
    { id: "time", header: t("ptm.time"), cell: ({ row: { original: b } }) => <b className="tabular-nums">{b.slot_at}</b> },
    { id: "class", header: t("ptm.class"), cell: ({ row: { original: b } }) => (b.section ? classLabel(b.section) : "") },
    {
      id: "student", header: t("ptm.student"),
      cell: ({ row: { original: b } }) => (
        <span className="block min-w-32 whitespace-normal">
          <span className="block break-words">{localName({ name: b.student, name_hi: b.student_hi })}</span>
          <span className="block text-sm text-muted-foreground tabular-nums">{b.admission_no}</span>
        </span>
      ),
    },
    { id: "parent", header: t("ptm.parent"), cell: ({ row: { original: b } }) => <span className="break-words">{b.parent}</span> },
  ];
  return (
    <Load q={q}>
      {(p) => (
        <div className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t("ptm.title")} · {day(p.on_date)}</DialogTitle>
            <DialogDescription>
              {p.section ? classLabel(p.section) : t("ptm.wholeSchool")} · {t("ptm.times", { from: p.starts_at, to: p.ends_at })}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap items-center gap-3">
            <Booking r={p} />
            <StateBadge r={p} />
          </div>
          {p.room && <p>{t("ptm.roomLine", { room: p.room })}</p>}
          {p.note && <p className="border-l-4 border-black pl-3 break-words">{p.note}</p>}
          <h3 className="text-lg font-semibold">{t("ptm.booked")}</h3>
          {p.bookings.length ? <DataTable columns={columns} rows={p.bookings} id={(b) => `${b.student_id}`} /> : <Empty title={p.slot_minutes == null ? t("ptm.noBooking") : t("ptm.noBooked")} />}
          {p.may_cancel && !off && (
            <div>
              <Button variant="destructive" className="h-11" onClick={() => setAsk({
                title: t("ptm.cancelAsk", { day: day(p.on_date) }),
                text: t("ptm.cancelText"),
                yes: t("ptm.cancel"),
                danger: true,
                run: () => get(school.PUT("/api/v1/ptm/{id}/cancel", { params: { path: { id } } })),
                done,
              })}><X aria-hidden /> {t("ptm.cancel")}</Button>
            </div>
          )}
          <AskDialog ask={ask} onClose={() => setAsk(null)} />
        </div>
      )}
    </Load>
  );
}

// ---- Setting one up

function SetUp({ o, section, done }: { o: Overview; section: Schema["SectionName"] | null; done: () => void }) {
  const { t } = useTranslation();
  const [on, setOn] = useState(first(o));
  const [from, setFrom] = useState("10:00");
  const [to, setTo] = useState("13:00");
  const [book, setBook] = useState(false);
  const [minutes, setMinutes] = useState<number>(10);
  const [room, setRoom] = useState("");
  const [note, setNote] = useState("");
  // A lost answer and a second press are one PTM on the server
  const sent = useRef<Schema["NewPtm"]>(undefined);
  const label = section ? classLabel(section) : "";
  const m = useMutation({
    mutationFn: (body: NewPtm) => {
      sent.current = keepClientId(sent.current, body, () => crypto.randomUUID());
      return get(school.POST("/api/v1/ptm", { body: sent.current }));
    },
    onSuccess: (made) => {
      toast.success(t("ptm.told", { n: number(made.told) }));
      done();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (m.isPending) return;
    m.mutate({
      section_id: section?.section_id ?? null, on_date: on, starts_at: from, ends_at: to,
      slot_minutes: book ? minutes : null, room: room.trim() || null, note: note.trim() || null,
    });
  };
  const slots = book ? slotCount(from, to, minutes) : 0;
  return (
    <form className="grid gap-4" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>{section ? t("ptm.newClass", { label }) : t("ptm.newDay")}</DialogTitle>
        <DialogDescription>{t(section ? "ptm.modeClassText" : "ptm.modeSchoolText")}</DialogDescription>
      </DialogHeader>
      <Field label={t("ptm.day")} type="date" value={on} min={first(o)} max={o.year_ends} required onChange={(e) => setOn(e.target.value)} />
      <div className="grid grid-cols-2 gap-3">
        <SelectField label={t("ptm.from")} value={from} onChange={(e) => setFrom(e.target.value)}>
          {PTM_CLOCK.map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
        </SelectField>
        <SelectField label={t("ptm.to")} value={to} onChange={(e) => setTo(e.target.value)}>
          {PTM_CLOCK.map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
        </SelectField>
      </div>
      <label className="flex min-h-11 items-center gap-3">
        <input type="checkbox" className="size-5 accent-primary" checked={book} onChange={(e) => setBook(e.target.checked)} />
        <span>{t("ptm.book")}</span>
      </label>
      {book && (
        <SelectField label={t("ptm.minutes")} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
          {SLOT_MINUTES.map((m) => <NativeSelectOption key={m} value={m}>{t("ptm.minutesN", { n: number(m) })}</NativeSelectOption>)}
        </SelectField>
      )}
      {book && slots > 0 && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Users className="size-4" aria-hidden /> {t("ptm.slotsForm", { minutes: number(minutes), of: number(slots) })}</p>}
      <Field label={t("ptm.room")} help={t("ptm.roomHelp")} value={room} maxLength={ROOM_MAX} onChange={(e) => setRoom(e.target.value)} />
      <AreaField label={t("ptm.note")} help={t("ptm.noteHelp")} value={note} maxLength={NOTE_MAX} onChange={(e) => setNote(e.target.value)} />
      <Note>{t("ptm.sendAskText")}</Note>
      <FormError error={m.error} />
      <Button type="submit" className="h-11" disabled={m.isPending}>{m.isPending ? t("app.loading") : section ? t("ptm.sendClass", { label }) : t("ptm.send")}</Button>
    </form>
  );
}
