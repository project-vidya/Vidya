import { Failure, localName, number, timeText, weekdayName, weekdays } from "@vidya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Printer } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Link, useLocation } from "react-router";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { AskLeave, leave } from "@/common/AskLeave";
import { Field, SelectField } from "@/common/fields";
import { Note, day as dayText, today } from "@/common/modules";
import { Empty, Load } from "@/common/states";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelectOptGroup, NativeSelectOption } from "@/components/ui/native-select";
import { errorText } from "@/i18n";
import { cn } from "@/lib/utils";
import { may, useMe, useReload } from "./session";

type Period = Schema["Period"];
type Timetable = Schema["SectionTimetable"];
type Busy = Schema["Busy"];

const ROOM_MAX = 20;
const sectionName = (s: { class_name: string; section_name: string }) => `${s.class_name}-${s.section_name}`;
const subjectName = (s: { subject: string; subject_hi?: string | null }) => localName({ name: s.subject, name_hi: s.subject_hi });

// ── A week, on the screen and on paper ──────────────────────────────────────

type Place = (day: number, period: Period) => ReactNode;
type WeekProps = { periods: Period[]; days: number[]; place: Place; row?: (period: Period) => ReactNode; paper?: boolean };

/** Periods down, days across, a break as a band. `row`: what goes over the name of a period. */
function Week({ periods, days, place, row, paper }: WeekProps) {
  const { t } = useTranslation();
  const line = paper ? "border border-black px-[1.5mm] py-[0.8mm]" : "border-t border-l px-3 py-2";
  const side = cn(line, "text-left align-top", !paper && "sticky left-0 z-[1] border-l-0 bg-secondary");
  const times = (p: Period) => `${timeText(p.starts_at)} - ${timeText(p.ends_at)}`;
  return (
    <table className={cn("w-full table-fixed", paper ? "border-collapse" : "min-w-[52rem] border-separate border-spacing-0")}>
      <thead>
        <tr>
          <th scope="col" className={cn(side, "border-t-0", paper ? "w-[34mm] border-t" : "w-32 sm:w-40")}>{t("audit.field.period")}</th>
          {days.map((d) => <th key={d} scope="col" className={cn(line, "text-left", !paper && "border-t-0 bg-secondary")}>{weekdayName(d)}</th>)}
        </tr>
      </thead>
      <tbody>
        {periods.map((p) => p.is_break ? (
          <tr key={p.id} className="break-inside-avoid">
            <th scope="row" colSpan={days.length + 1} className={cn(line, "text-left", !paper && "border-l-0 bg-secondary")}>
              <span className={cn("inline-flex flex-wrap gap-x-3 tabular-nums", !paper && "sticky left-3")}>{p.name} <span className="font-normal">{times(p)}</span></span>
            </th>
          </tr>
        ) : (
          <tr key={p.id} className="break-inside-avoid">
            <th scope="row" className={cn(side, "break-words")}>{row?.(p)}{p.name}<span className="block text-[0.85em] font-normal tabular-nums">{times(p)}</span></th>
            {days.map((d) => <td key={d} className={cn(line, "relative align-top break-words", !paper && "h-18")}>{place(d, p)}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Lines({ lines: [first, ...more] }: { lines: (string | null | undefined | false)[] }) {
  return <><b className="block leading-tight">{first}</b>{more.map((x, i) => x && <span key={i} className="block text-[0.9em] leading-snug">{x}</span>)}</>;
}

/** What is saved, on one sheet. Never on the screen, see `data-print` in index.css. */
function Paper({ title, ...week }: { title: string } & WeekProps) {
  const { t } = useTranslation();
  const me = useMe();
  const n = week.periods.length;
  return createPortal(
    <div data-print="page" className={cn("hidden bg-white leading-tight text-black print:block", n > 15 ? "text-[5.5pt]" : n > 13 ? "text-[6.5pt]" : n > 10 ? "text-[8pt]" : "text-[9.5pt]")}>
      {/* Only while this page is open: the lists of other pages stand upright */}
      <style>{"@page { size: A4 landscape; margin: 9mm; }"}</style>
      <div className="mb-[2mm] flex items-end justify-between gap-[5mm]">
        <div>
          <p className="text-[10pt]">{localName(me.school)}</p>
          <h1 className="text-[15pt] font-bold">{t("nav.timetable")}: {title}</h1>
        </div>
        <p className="text-[9pt]">{t("codes.printed", { date: dayText(today()) })}</p>
      </div>
      <Week {...week} paper />
    </div>,
    document.body,
  );
}

function Head({ title, unsaved }: { title: string; unsaved?: boolean }) {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  const opened = useLocation().state === "opened";
  useEffect(() => {
    if (!opened) return;
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [opened]);
  return (
    <>
      <Link to="/admin/timetable" className={cn(buttonVariants({ variant: "outline" }), "h-11 self-start justify-self-start")}><ArrowLeft aria-hidden /> {t("timetablePanel.all")}</Link>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 ref={heading} tabIndex={-1} className="min-w-0 text-xl font-bold break-words outline-none">{title}</h2>
        {/* The sheet shows what is saved */}
        <Button variant="outline" className="h-11" disabled={unsaved} onClick={() => window.print()}><Printer aria-hidden /> {t("app.print")}</Button>
      </div>
    </>
  );
}

const Screen = ({ children }: { children: ReactNode }) => <div className="min-w-0 overflow-x-auto rounded-xl border">{children}</div>;

// ── A teacher ───────────────────────────────────────────────────────────────

export function TeacherWeek({ id }: { id: number }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["admin", "timetable", "teacher", id], queryFn: () => get(school.GET("/api/v1/timetable/teachers/{user_id}", { params: { path: { user_id: id } } })) });
  return (
    <Load q={q}>
      {(d) => {
        const place = (free: ReactNode): Place => (day, p) => {
          const l = d.lessons.find((x) => x.weekday === day && x.period_id === p.id);
          return l ? <Lines lines={[sectionName(l), subjectName(l), l.room && t("timetablePanel.inRoom", { room: l.room })]} /> : free;
        };
        const week = { periods: d.periods, days: d.days };
        return (
          <section className="grid min-w-0 gap-4">
            <Head title={d.name} />
            <p>{t("timetablePanel.lessons", { n: number(d.lessons.length) })}</p>
            <Screen><Week {...week} place={place(<span className="text-muted-foreground">{t("timetablePanel.free")}</span>)} /></Screen>
            <Paper title={d.name} {...week} place={place(null)} />
          </section>
        );
      }}
    </Load>
  );
}

// ── A section ───────────────────────────────────────────────────────────────

/** `null`: no lesson */
type Cell = { subject_id: number; user_id: number | null; room: string | null } | null;
/** By weekday and period */
type Cells = Record<string, Cell>;
/** Not the same in all chosen places */
const MIXED = "MIXED";
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

type Picked = { from: [number, number]; at: [number, number]; days: number[]; periods: number[] };

/** Days and periods can become fewer. The keyboard still needs a place to begin. */
function within(p: Picked, days: number, periods: number): Picked {
  const inside = ([i, j]: [number, number]): [number, number] => [Math.max(0, Math.min(i, days - 1)), Math.max(0, Math.min(j, periods - 1))];
  const at = inside(p.at);
  const left = { days: p.days.filter((i) => i < days), periods: p.periods.filter((j) => j < periods) };
  return { from: inside(p.from), at, days: left.days.length ? left.days : [at[0]], periods: left.periods.length ? left.periods : [at[1]] };
}

const placeOf = (day: number, period: number) => `${day}-${period}`;
const cellId = (at: string) => `lesson-${at}`;
const busyAt = (busy: Busy[], user: number | null | undefined, at: string) => busy.find((b) => b.user_id === user && placeOf(b.weekday, b.period_id) === at);
const teachersOf = (d: Timetable, subject: number) => d.choices.find((c) => c.subject_id === subject)?.teachers ?? [];
const range = (a: number, b: number) => Array.from({ length: Math.abs(a - b) + 1 }, (_, i) => Math.min(a, b) + i);

/** What is saved, and over it what was changed here: so a change by somebody else in another place stays. */
function weekOf(d: Timetable, draft: Cells): Cells {
  const open = new Set(d.periods.filter((p) => !p.is_break).map((p) => String(p.id)));
  return Object.fromEntries([
    ...d.lessons.map((l): [string, Cell] => [placeOf(l.weekday, l.period_id), { subject_id: l.subject_id, user_id: l.user_id ?? null, room: l.room ?? null }]),
    ...Object.entries(draft).filter(([at]) => open.has(at.split("-")[1]!)),
  ]);
}

/** Why the server would refuse this lesson: the teacher is elsewhere, or not named for the subject any more. */
function troubleOf(d: Timetable, at: string, cell: Cell): Busy | "NOT_NAMED" | undefined {
  if (!cell?.user_id) return;
  return teachersOf(d, cell.subject_id).some((x) => x.user_id === cell.user_id) ? busyAt(d.busy, cell.user_id, at) : "NOT_NAMED";
}
const troubles = (d: Timetable, week: Cells) => Object.keys(week).filter((at) => troubleOf(d, at, week[at]!));

const keyOf = (id: number) => ["admin", "timetable", "section", id];
const load = (id: number) => get(school.GET("/api/v1/timetable/sections/{id}", { params: { path: { id } } }));

export function SectionWeek({ id, changes }: { id: number; changes: boolean }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: keyOf(id), queryFn: () => load(id) });
  return (
    <Load q={q}>
      {(d) => (d.periods.length ? <Section d={d} changes={changes} /> : (
        <><Head title={`${t("people.class")} ${sectionName(d)}`} unsaved /><div className="rounded-xl border"><Empty title={t("timetablePanel.nothing")} text={t("timetablePanel.nothingText")} /></div></>
      ))}
    </Load>
  );
}

function Section({ d, changes }: { d: Timetable; changes: boolean }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const reload = useReload();
  const [draft, setDraft] = useState<Cells>({});
  // The week that the draft began with. Loading a newer one does not mean that anybody looked at it
  const [base, setBase] = useState(d.version);
  // Places of the draft whose period is gone
  const [gone, setGone] = useState<string[]>([]);
  const lessonPeriods = d.periods.filter((p) => !p.is_break);
  // Counted from 0 in the days and periods shown. `from`: where the chosen block begins, `at`: where the keyboard is
  const [chosenAt, setPicked] = useState<Picked>({ from: [0, 0], at: [0, 0], days: [0], periods: [0] });
  const picked = within(chosenAt, d.days.length, lessonPeriods.length);
  const subject = useRef<HTMLSelectElement>(null);

  const saved = weekOf(d, {});
  const week = weekOf(d, draft);
  const isChanged = (at: string) => JSON.stringify(week[at] ?? null) !== JSON.stringify(saved[at] ?? null);
  const changed = Object.keys(week).filter(isChanged).length;
  const wrong = troubles(d, week);

  const at = (i: number, j: number) => (d.days[i] && lessonPeriods[j] ? placeOf(d.days[i], lessonPeriods[j].id) : null);
  const days = picked.days.flatMap((i) => d.days[i] ?? []);
  const periods = picked.periods.flatMap((j) => lessonPeriods[j] ?? []);
  const chosen = days.flatMap((day) => periods.map((p) => placeOf(day, p.id)));
  const focus = (place: string | null) => { if (place) document.getElementById(cellId(place))?.focus(); };
  const pick = (i: number, j: number, more = false) => setPicked((old) => {
    const from = more ? old.from : ([i, j] as [number, number]);
    return { from, at: [i, j], days: range(from[0], i), periods: range(from[1], j) };
  });
  /** To a place far away, such as one that cannot be saved */
  const goTo = (place: string) => {
    const [day, period] = place.split("-").map(Number);
    pick(d.days.indexOf(day!), lessonPeriods.findIndex((p) => p.id === period));
    focus(place);
  };

  const m = useMutation({
    mutationFn: async () => {
      // Meanwhile somebody may have changed this section or the periods, or given a teacher a lesson elsewhere
      const now = await load(d.section_id);
      const open = new Set(now.periods.filter((p) => !p.is_break).map((p) => p.id));
      const lost = Object.keys(draft).filter((x) => !open.has(Number(x.split("-")[1])));
      if (lost.length) {
        setGone([...new Set(lost.filter((x) => draft[x]).map(placeName))]);
        setDraft(Object.fromEntries(Object.entries(draft).filter(([x]) => !lost.includes(x))));
      }
      client.setQueryData(keyOf(d.section_id), now);
      if (lost.length || now.version !== base) {
        setBase(now.version);
        throw new Failure("timetable_changed");
      }
      const all = weekOf(now, draft);
      const before = troubles(now, all);
      if (before.length) return before;
      const lessons = Object.entries(all).flatMap(([place, cell]) => {
        const [weekday, period_id] = place.split("-").map(Number);
        return cell ? [{ ...cell, weekday: weekday!, period_id: period_id! }] : [];
      });
      const saving = get(school.PUT("/api/v1/timetable/sections/{id}", { params: { path: { id: d.section_id } }, body: { version: now.version, lessons } }));
      const { clashes, version } = await saving.catch(async (e: unknown) => {
        // In this very moment
        if (e instanceof Failure && e.code === "timetable_changed") {
          const newest = await load(d.section_id);
          client.setQueryData(keyOf(d.section_id), newest);
          setBase(newest.version);
        }
        throw e;
      });
      setBase(version);
      if (clashes.length) client.setQueryData(keyOf(d.section_id), { ...now, busy: [...now.busy, ...clashes] });
      else await reload();
      return clashes.map((c) => placeOf(c.weekday, c.period_id));
    },
    onSuccess: ([refused]) => {
      if (refused) return goTo(refused);
      toast.success(t("app.saved"));
      // When the new week could not be loaded, the draft is the only one that shows it
      if (client.getQueryState(keyOf(d.section_id))?.status !== "error") setDraft({});
      focus(at(...picked.at));
    },
  });

  /** Changes every chosen place at once */
  const put = (change: (old: Cell, at: string) => Cell) => {
    if (m.isPending) return;
    m.reset();
    setGone([]);
    if (!changed) setBase(d.version);
    setDraft({ ...draft, ...Object.fromEntries(chosen.map((x) => [x, change(week[x] ?? null, x)])) });
  };
  const putSubject = (id: number) => put((old, x) => {
    if (!id) return null;
    const [only, ...others] = teachersOf(d, id).filter((c) => c.is_active);
    const teacher = only && !others.length && !busyAt(d.busy, only.user_id, x) ? only.user_id : null;
    return { subject_id: id, user_id: old?.subject_id === id && old.user_id ? old.user_id : teacher, room: old?.room ?? null };
  });
  const same = <T,>(of: (cell: Cell) => T) => {
    const all = new Set(chosen.map((x) => of(week[x] ?? null)));
    return all.size === 1 ? [...all][0]! : MIXED;
  };

  const key = (e: KeyboardEvent, i: number, j: number) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const step = ARROWS[e.key];
    const next = step && at(i + step[0], j + step[1]);
    if (step) e.preventDefault();
    if (step && next) {
      pick(i + step[0], j + step[1], e.shiftKey);
      focus(next);
    } else if (e.key === "Enter") {
      e.preventDefault();
      subject.current?.focus();
    } else if (e.key === "Delete" || e.key === "Backspace") put(() => null);
    // The letter itself then chooses in the list
    else if (/^\p{L}$/u.test(e.key)) subject.current?.focus();
  };
  /** Enter: on to the period below. Escape: back */
  const keyInBar = (e: KeyboardEvent) => {
    const field = e.target instanceof HTMLSelectElement || (e.target instanceof HTMLInputElement && e.target.type === "text");
    if (e.key !== "Escape" && !(e.key === "Enter" && field)) return;
    e.preventDefault();
    const [i, j] = picked.at;
    const next: [number, number] = e.key === "Escape" ? [i, j] : at(i, j + 1) ? [i, j + 1] : at(i + 1, 0) ? [i + 1, 0] : [i, j];
    if (e.key === "Enter") pick(...next);
    focus(at(...next));
  };

  const title = `${t("people.class")} ${sectionName(d)}`;
  const teacherName = (cell: Cell) => !!cell?.user_id && (teachersOf(d, cell.subject_id).find((x) => x.user_id === cell.user_id)?.name ?? t("timetablePanel.notNamed"));
  const lines = (at: string, cell: NonNullable<Cell>) => {
    const choice = d.choices.find((c) => c.subject_id === cell.subject_id);
    const trouble = troubleOf(d, at, cell);
    return [choice && subjectName(choice), teacherName(cell), trouble && trouble !== "NOT_NAMED" && t("timetablePanel.busy", { where: sectionName(trouble) }), cell.room && t("timetablePanel.inRoom", { room: cell.room })];
  };
  const placeName = (at: string) => {
    const [day, period] = at.split("-").map(Number);
    return `${weekdayName(day!)}, ${d.periods.find((p) => p.id === period)?.name}`;
  };
  const place: Place = (day, p) => {
    const x = placeOf(day, p.id);
    const cell = week[x];
    const [i, j] = [d.days.indexOf(day), lessonPeriods.indexOf(p)];
    const bad = wrong.includes(x);
    const shown = cell ? lines(x, cell) : [];
    const missing = cell && !cell.user_id && t("timetablePanel.noTeacher");
    const words = [placeName(x), ...(cell ? [...shown, missing] : [t("timetablePanel.noLesson")]), isChanged(x) && t("year.notSaved")];
    return (
      <>
        {changes && (
          <button
            type="button" id={cellId(x)} aria-label={words.filter(Boolean).join(", ")} aria-pressed={chosen.includes(x)}
            tabIndex={i === picked.at[0] && j === picked.at[1] ? 0 : -1} onClick={(e) => pick(i, j, e.shiftKey)} onKeyDown={(e) => key(e, i, j)}
            className={cn(
              "absolute inset-1 scroll-mt-24 scroll-mb-64 scroll-ml-36 rounded-lg select-none hover:ring-2 hover:ring-input aria-pressed:ring-3",
              bad ? "bg-black aria-pressed:ring-primary" : "aria-pressed:bg-secondary aria-pressed:ring-black",
            )}
          />
        )}
        <div aria-hidden={changes || undefined} className={cn("pointer-events-none relative", bad && "text-white")}>
          {cell && <Lines lines={shown} />}
          {missing && <span className="block text-[0.9em] leading-snug font-semibold text-primary">{missing}</span>}
          {isChanged(x) && <span className="absolute top-0.5 -right-1 size-2 rounded-full bg-primary" />}
        </div>
      </>
    );
  };
  const shown = { periods: d.periods, days: d.days };

  return (
    // Not a grid: there the bar could not leave its own row, and would not stay in sight
    <section className="flex min-w-0 flex-col gap-4">
      <Head title={title} unsaved={changed > 0} />
      {wrong.length > 0 && (
        <div role="alert" className="grid gap-2 rounded-xl bg-black p-5 text-white">
          <p className="text-lg font-bold">{t("timetablePanel.cannot")}</p>
          <ul className="grid list-disc gap-1 pl-5">
            {wrong.map((x) => (
              <li key={x}><button type="button" className="min-h-9 text-left underline underline-offset-4" onClick={() => goTo(x)}>{placeName(x)}: {lines(x, week[x]!).filter(Boolean).join(", ")}</button></li>
            ))}
          </ul>
        </div>
      )}
      {gone.length > 0 && <p role="alert" className="rounded-xl bg-black p-5 text-white">{t("timetablePanel.gone", { places: gone.join("; ") })}</p>}
      {changes && lessonPeriods.length > 0 && <p className="hidden text-sm text-muted-foreground md:block">{t("timetablePanel.keys")}</p>}
      <Screen>
        <Week
          {...shown} place={place}
          row={changes ? (p) => (
            <button
              type="button" aria-label={t("timetablePanel.wholeRow", { name: p.name })} className="absolute inset-1 rounded-lg hover:ring-2 hover:ring-input"
              onClick={() => { const j = lessonPeriods.indexOf(p); setPicked({ from: [0, j], at: [0, j], days: d.days.map((_, i) => i), periods: [j] }); }}
            />
          ) : undefined}
        />
      </Screen>
      {changes && chosen.length > 0 && (
        <Bar
          d={d} days={picked.days} name={`${days.map((x) => (days.length > 1 ? weekdays()[x - 1]!.name : weekdayName(x))).join(", ")}: ${periods.map((p) => p.name).join(", ")}`}
          onDays={(next) => setPicked({ ...picked, days: next })}
          subjectRef={subject} subject={{ value: same((c) => c?.subject_id ?? 0), put: putSubject }}
          teacher={{ value: same((c) => c?.user_id ?? 0), put: (id) => put((old) => old && { ...old, user_id: id || null }), busy: (id) => chosen.flatMap((x) => busyAt(d.busy, id, x) ?? []) }}
          room={{ value: same((c) => c?.room ?? ""), put: (room) => put((old) => old && { ...old, room: room || null }) }}
          onKeyDown={keyInBar}
        >
          {!!m.error && <p role="alert" className="w-full font-semibold">{errorText(m.error)}</p>}
          <p role="status" className="font-semibold tabular-nums empty:hidden">{changed > 0 && t("attendancePanel.changedN", { n: number(changed) })}</p>
          {changed > 0 && <Button variant="outline" className="h-11 text-black" onClick={() => leave(() => { if (!m.isPending) { m.reset(); setDraft({}); } })}>{t("app.cancel")}</Button>}
          <Button className="h-11" disabled={!changed} aria-busy={m.isPending} onClick={() => { if (!m.isPending) m.mutate(); }}>{t(m.isPending ? "app.loading" : "timetablePanel.save")}</Button>
        </Bar>
      )}
      <Paper
        title={title} {...shown}
        place={(day, p) => { const x = placeOf(day, p.id); return saved[x] && <Lines lines={lines(x, saved[x])} />; }}
      />
      <AskLeave unsaved={changed > 0} />
    </section>
  );
}

type One<T> = { value: T | typeof MIXED; put: (value: T) => void };

/** What stands in the chosen places. It stays in sight, and every choice shows in the week at once. */
function Bar({ d, name, days, onDays, subjectRef, subject, teacher, room, onKeyDown, children }: {
  d: Timetable;
  name: string;
  /** The chosen ones, counted from 0 in `d.days` */
  days: number[];
  onDays: (days: number[]) => void;
  subjectRef: RefObject<HTMLSelectElement | null>;
  subject: One<number>;
  teacher: One<number> & { busy: (user: number) => Busy[] };
  room: One<string>;
  onKeyDown: (e: KeyboardEvent) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const me = useMe();
  const teachers = subject.value === MIXED ? [] : teachersOf(d, subject.value);
  const lesson = subject.value !== 0;
  const unnamed = lesson && subject.value !== MIXED && !teachers.length;
  // A teacher who is not named any more is in no list
  const known = teacher.value === 0 || teachers.some((x) => x.user_id === teacher.value);
  const mixed = <NativeSelectOption value={MIXED} disabled hidden>{t("people.choose")}</NativeSelectOption>;
  const group = (label: string, all: Timetable["choices"]) => all.length > 0 && (
    <NativeSelectOptGroup label={label}>{all.map((c) => <NativeSelectOption key={c.subject_id} value={c.subject_id}>{subjectName(c)}</NativeSelectOption>)}</NativeSelectOptGroup>
  );
  return (
    <div role="group" aria-label={name} className="sticky bottom-3 z-10 grid max-h-[45dvh] gap-3 overflow-y-auto rounded-xl bg-black p-4 text-white" onKeyDown={onKeyDown}>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <p className="min-w-0 flex-1 basis-40 font-bold sm:text-lg">{name}</p>
        {children}
      </div>
      <div className="grid grid-cols-[1fr_1fr_5rem] items-end gap-3 lg:grid-cols-[1fr_1fr_8rem_auto]">
        <SelectField label={t("setup.subject")} ref={subjectRef} className="w-full text-black" value={subject.value} onChange={(e) => subject.put(Number(e.target.value))}>
          {mixed}
          <NativeSelectOption value={0}>{t("timetablePanel.noLesson")}</NativeSelectOption>
          {group(t("timetablePanel.withTeacher"), d.choices.filter((c) => c.teachers.length))}
          {group(t("timetablePanel.withoutTeacher"), d.choices.filter((c) => !c.teachers.length))}
        </SelectField>
        <SelectField label={t("setup.teacher")} className="w-full text-black" disabled={!teachers.length} value={known ? teacher.value : MIXED} onChange={(e) => teacher.put(Number(e.target.value))}>
          {mixed}
          <NativeSelectOption value={0}>{lesson && t("timetablePanel.noTeacher")}</NativeSelectOption>
          {teachers.map((x) => {
            const busy = [...new Set(teacher.busy(x.user_id).map(sectionName))].join(", ");
            const notes = [!x.is_active && t("people.blockedNow"), busy && t("timetablePanel.busy", { where: busy })].filter(Boolean).join(", ");
            return <NativeSelectOption key={x.user_id} value={x.user_id} disabled={!!busy}>{x.name}{notes && ` (${notes})`}</NativeSelectOption>;
          })}
        </SelectField>
        <Field
          label={t("audit.field.room")} type="text" className="text-black" maxLength={ROOM_MAX} autoComplete="off" disabled={!lesson}
          value={room.value === MIXED ? "" : room.value} placeholder={room.value === MIXED ? t("timetablePanel.different") : undefined} onChange={(e) => room.put(e.target.value)}
        />
        <fieldset className="col-span-3 flex min-w-0 gap-1.5 overflow-x-auto lg:col-span-1">
          <legend className="mb-2.5 text-[15px] leading-none font-semibold max-lg:sr-only">{t("timetablePanel.onDays")}</legend>
          {d.days.map((day, i) => (
            <label key={day} className="flex min-h-11 cursor-pointer items-center gap-1.5 rounded-lg border border-white px-2 has-checked:bg-white has-checked:font-semibold has-checked:text-black">
              <input
                type="checkbox" className="size-4 accent-primary" checked={days.includes(i)}
                // One day always stays
                onChange={(e) => { const next = e.target.checked ? [...days, i].sort() : days.filter((x) => x !== i); if (next.length) onDays(next); }}
              />
              {weekdays()[day - 1]!.name}
            </label>
          ))}
        </fieldset>
      </div>
      {!d.choices.length ? <Note>{t("setup.noSubjects")}. {t("setup.noSubjectsText")}{may(me, "SEE_SCHOOL") && <SetupLink part="subjects" />}</Note>
        : unnamed && <Note>{t("timetablePanel.nobodyNamed")}{may(me, "SEE_SCHOOL") && <SetupLink part="classes" />}</Note>}
    </div>
  );
}

function SetupLink({ part }: { part: string }) {
  const { t } = useTranslation();
  return <> <Link to={`/admin/setup?part=${part}`} className="font-bold underline underline-offset-4">{t("timetablePanel.toSetup")}</Link></>;
}
