import { startMark, whyClosed } from "@vidya/shared";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronLeft, ChevronRight, Pencil, Undo2 } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, useLocation, useSearchParams } from "react-router";
import { Failure, get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { AskLeave, leave } from "@/common/AskLeave";
import { DataTable, Heading, type Columns } from "@/common/DataTable";
import { Field } from "@/common/fields";
import { Note, day, today as todayHere } from "@/common/modules";
import { Empty, Load, Spinner } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorText, localName, number, when } from "@/i18n";
import { cn } from "@/lib/utils";
import { may, orNothing, useMe, useReload, uses } from "./session";

type Section = Schema["DaySection"];
type Day = Schema["AttendanceDay"];
type Register = Schema["Register"];
type Student = Schema["RegisterRow"];
/** `null`: no mark */
export type Mark = Schema["Mark"] | null;
type Marks = Record<number, Mark>;

/** In the order of the keys 1 to 5 */
export const MARKS = ["PRESENT", "ABSENT", "LATE", "HALF_DAY", "LEAVE"] as const;
const COUNTS = [["ABSENT", "absent"], ["LATE", "late"], ["HALF_DAY", "half_day"], ["LEAVE", "leave"], ["PRESENT", "present"]] as const;
/** So many days later the parents of an absent child still get a message */
const TELLS_DAYS = 7;
const REASON_MAX = 300;
/** Nobody knows whether it was saved */
const LOST = ["offline", "server_error", "unknown"];
/** The form can be sent again as it is, or with a small change. After any other answer the register is not what it was */
const STAYS = [...LOST, "reason_needed", "nothing_marked"];

const DAY_MS = 86_400_000;
const later = (iso: string, days: number) => new Date(Date.parse(iso) + days * DAY_MS).toISOString().slice(0, 10);
export const isDay = (x: string | null): x is string => !!x && !Number.isNaN(Date.parse(x)) && later(x, 0) === x;
const sectionName = (s: { class_name: string; section_name: string }) => `${s.class_name}-${s.section_name}`;
const who = (s: Student) => `${localName(s)} (${s.student_id})`;

/** Monday 28/12/2026, in the chosen language */
export function useDayName() {
  const { i18n } = useTranslation();
  return (on: string) => `${new Intl.DateTimeFormat(i18n.language, { weekday: "long", timeZone: "UTC" }).format(Date.parse(on))} ${day(on)}`;
}

// ── The page: one day, and one section of it ────────────────────────────────

export function AttendancePage() {
  const { t } = useTranslation();
  const off = !uses(useMe(), "ATTENDANCE");
  const [params, setParams] = useSearchParams();
  const asked = params.get("on");
  const on = isDay(asked) ? asked : undefined;
  const section = Number(params.get("section")) || undefined;
  const q = useQuery({
    queryKey: ["admin", "attendance", "day", on ?? "today", off],
    queryFn: () => get(school.GET("/api/v1/attendance", { params: { query: { on } } })).catch(orNothing<Day | null>(off, null)),
    // The buttons for the day need to know today and the start of the year also while another day loads
    placeholderData: keepPreviousData,
    refetchInterval: ({ state: { data } }) => (!off && data && data.on === data.today ? 60_000 : false),
  });
  const today = q.data?.today ?? todayHere();
  const shown = on ?? today;
  const search = (at: string, id?: number) => ({ ...(at !== today || id ? { on: at } : {}), ...(id ? { section: String(id) } : {}) });
  const to = (at: string, id?: number) => ({ pathname: "/admin/attendance", search: `?${new URLSearchParams(search(at, id))}` });

  const loaded = q.isPlaceholderData ? undefined : q.data;
  const only = loaded?.sections.length === 1 ? loaded.sections[0]!.section_id : undefined;
  // A register always has its day in the address: left open over night it must not turn into the next day
  const open = section ?? only;
  if (loaded && open && !(section && on)) return <Navigate to={to(shown, open)} replace />;

  return (
    <>
      <Heading title={t("nav.attendance")} />
      {off && <p className="rounded-xl bg-black p-5 text-white">{t("moduleOff.look")}</p>}
      <DayBar on={shown} today={today} start={q.data?.year_starts_on} onGo={(at) => setParams(search(at, section), { replace: true })} />
      {section && on ? (
        <SectionDay
          key={`${section} ${on}`} id={section} on={on} off={off}
          name={loaded?.sections.find((s) => s.section_id === section)}
          back={section !== only && (
            <Link to={to(on)} className={buttonVariants({ variant: "outline", className: "h-11 justify-self-start" })}><ArrowLeft aria-hidden /> {t("attendancePanel.all")}</Link>
          )}
        />
      ) : q.isPlaceholderData ? <Spinner /> : (
        <Load q={q}>{(d) => d ? <Sections d={d} to={(id) => to(d.on, id)} /> : <Box><Empty title={t("attendancePanel.nothing")} /></Box>}</Load>
      )}
    </>
  );
}

export const Box = ({ children }: { children: ReactNode }) => <div className="rounded-xl border">{children}</div>;

/** `last`: the last day to go to, when that is not today */
export function DayBar({ on, today, start, last = today, onGo }: { on: string; today: string; start?: string; last?: string; onGo: (on: string) => void }) {
  const { t } = useTranslation();
  const name = useDayName();
  const pick = useRef<HTMLInputElement>(null);
  // Not while somebody types into it: half a date is a date too
  useEffect(() => {
    if (pick.current && pick.current !== document.activeElement) pick.current.value = on;
  }, [on]);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="outline" size="icon" className="size-11" aria-label={t("attendancePanel.previousDay")} disabled={!!start && on <= start} onClick={() => onGo(later(on, -1))}><ChevronLeft aria-hidden /></Button>
      <p role="status" className="min-w-48 text-center text-xl font-bold tabular-nums sm:min-w-60">{name(on)}</p>
      <Button variant="outline" size="icon" className="size-11" aria-label={t("attendancePanel.nextDay")} disabled={on >= last} onClick={() => onGo(later(on, 1))}><ChevronRight aria-hidden /></Button>
      <Button variant="outline" className="h-11" disabled={on === today} onClick={() => onGo(today)}>{t("attendancePanel.today")}</Button>
      <label className="flex items-center gap-2 font-medium lg:ml-auto">
        {t("attendancePanel.goTo")}
        <Input
          ref={pick} type="date" className="w-44" min={start} max={last} defaultValue={on}
          onChange={(e) => { const x = e.target.value; if (isDay(x) && x !== on && x <= last && (!start || x >= start)) onGo(x); }}
          onBlur={(e) => { e.target.value = on; }}
        />
      </label>
    </div>
  );
}

function Sections({ d, to }: { d: Day; to: (id: number) => { pathname: string; search: string } }) {
  const { t } = useTranslation();
  const everywhere = may(useMe(), "SEE_ATTENDANCE", true);
  if (!d.sections.length) {
    return <Box><Empty title={t(everywhere ? "attendancePanel.noSections" : "people.noOwnClass")} text={everywhere ? undefined : t("people.noOwnClassText")} /></Box>;
  }
  // On a day off or a holiday, unless somebody has marked it all the same
  const closed = d.sections.filter((s) => s.closed);
  const open = d.sections.filter((s) => !s.saved && !s.closed);
  const marked = d.sections.filter((s) => s.saved);
  const count = (n: number) => <span className={cn("tabular-nums", n ? "font-semibold" : "text-muted-foreground")}>{number(n)}</span>;
  const columns: Columns<Section> = [
    {
      id: "class", header: t("people.class"),
      cell: ({ row: { original: s } }) => (
        <Link to={to(s.section_id)} state="opened" className="inline-flex min-h-11 min-w-11 items-center text-base font-bold text-primary underline underline-offset-4">{sectionName(s)}</Link>
      ),
    },
    {
      id: "by", header: t("attendancePanel.by"),
      cell: ({ row: { original: { saved } } }) => saved && (
        <>
          <b>{saved.by}</b>
          <p className="text-sm text-muted-foreground tabular-nums">{when(saved.at)}</p>
          {saved.corrected && <Badge variant="outline">{t("attendancePanel.corrected")}</Badge>}
        </>
      ),
    },
    ...COUNTS.map(([mark, key]) => ({ id: key, header: t(`attendance.mark.${mark}`), cell: ({ row }: { row: { original: Section } }) => count(row.original.counts[key]) })),
    { id: "without", header: t("attendancePanel.without"), cell: ({ row }) => count(row.original.without) },
  ];
  return (
    <>
      {closed.length === d.sections.length ? (
        <p className="rounded-xl bg-black p-5 text-lg font-semibold text-white">{t("attendancePanel.closedDay", { why: [...new Set(closed.map((s) => whyClosed(s.closed!)))].join(", ") })}</p>
      ) : (
        <div className="grid gap-1">
          <p className="text-lg font-semibold">{t("attendancePanel.count", { n: number(marked.length), all: number(d.sections.length - closed.length) })}</p>
          {!marked.length && <p className="text-muted-foreground">{t("attendancePanel.noneMarked")}</p>}
        </div>
      )}
      <Tiles title={t("attendancePanel.notMarked")} sections={open} to={to} line={(s) => t("attendancePanel.children", { n: number(s.without) })} />
      {marked.length > 0 && (
        <section className="grid min-w-0 gap-3">
          <h2 className="text-xl font-bold">{t("attendancePanel.marked")}</h2>
          <DataTable columns={columns} rows={marked} id={(s) => s.section_id} />
        </section>
      )}
      <Tiles title={t("attendancePanel.closed")} sections={closed} to={to} line={(s) => whyClosed(s.closed!)} />
    </>
  );
}

/** Sections without marks, each with a line under its name */
function Tiles({ title, sections, to, line }: { title: string; sections: Section[]; to: (id: number) => { pathname: string; search: string }; line: (s: Section) => string }) {
  const { t } = useTranslation();
  return sections.length > 0 && (
    <section className="grid gap-3">
      <h2 className="text-xl font-bold">{title}</h2>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {sections.map((s) => (
          <li key={s.section_id}>
            <Link to={to(s.section_id)} state="opened" className="flex min-h-14 items-center justify-between gap-2 rounded-xl border p-4 transition-colors hover:border-primary">
              <span className="min-w-0">
                <b className="block text-lg break-words"><span className="sr-only">{t("people.class")} </span>{sectionName(s)}</b>
                <span className="block text-sm break-words text-muted-foreground tabular-nums">{line(s)}</span>
              </span>
              <ChevronRight className="size-5 shrink-0 text-primary" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ── One section on one day ──────────────────────────────────────────────────

/** What the form starts with. Nobody has marked the day: everybody is present, or on approved leave, until somebody changes it */
const startOf = (r: Register, s: Student): Mark => startMark(s, !!r.saved);
const markOf = (r: Register, marks: Marks, s: Student): Mark => (s.id in marks ? marks[s.id]! : startOf(r, s));
/** The children for whom these marks are different from what stands there */
const differing = (r: Register, marks: Marks) => r.students.filter((s) => s.id in marks && marks[s.id] !== startOf(r, s));

/** Said above the register until it is closed or something is saved */
type Notice = { is: "LEFT_OUT"; names: string[]; instead: string[] } | { is: "REFUSED"; title: string; text: string; mine: Marks };
type Change = { s: Student; from: Mark; to: Mark };

function SectionDay({ id, on, off, name, back }: { id: number; on: string; off: boolean; name?: Section; back: ReactNode }) {
  const { t } = useTranslation();
  const dayName = useDayName();
  const me = useMe();
  // Whoever may correct can also take back a day they have marked themselves today, without a correction first
  const corrects = may(me, "CORRECT_ATTENDANCE");
  const client = useQueryClient();
  const reload = useReload();
  const queryKey = ["admin", "attendance", "section", id, on];
  const q = useQuery({ queryKey, queryFn: () => get(school.GET("/api/v1/attendance/sections/{id}", { params: { path: { id }, query: { on } } })) });
  // Only what differs from `base`, the register it was made from. `lost`: sent like this, and nobody knows whether it was saved
  const [draft, setDraft] = useState<{ base: Register; marks: Marks; lost?: boolean } | null>(null);
  const [correcting, setCorrecting] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<Element | null>(null);
  const sent = useRef<{ form: string; id: string } | null>(null);
  const saving = useRef(false);

  const now = q.data;
  const can = off || !now ? "NO" : now.may;
  // Not while a question is open: what is being saved there comes back as a newer register too
  if (draft && now && !ask) {
    const newer = now.version !== draft.base.version;
    if (newer || can === "NO") {
      // As after a refusal. What was sent before and stands there now has arrived after all
      const arrived = draft.lost && !differing(now, draft.marks).length;
      setDraft(null);
      setCorrecting(false);
      setNotice(arrived ? null : {
        is: "REFUSED", title: t("attendancePanel.notSaved"),
        text: t(newer ? "error.attendance_changed" : off ? "error.module_off" : now.closed ? "error.school_closed" : "attendancePanel.onlyOffice"),
        mine: { ...(notice?.is === "REFUSED" && notice.mine), ...draft.marks },
      });
    } else if (can === "WITH_REASON" && !correcting) {
      // Midnight has passed: the same marks can still be saved, now with a reason
      setCorrecting(true);
    }
  }

  const opened = useLocation().state === "opened";
  useEffect(() => {
    if (!opened) return;
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [opened]);

  const openAsk = (a: Ask) => {
    opener.current = document.activeElement;
    setAsk(a);
  };
  /** The same form keeps its ID while nobody knows whether it was saved, so that it never counts twice */
  const once = async <T,>(form: object, send: (client_id: string) => Promise<T>) => {
    const text = JSON.stringify(form);
    if (sent.current?.form !== text) sent.current = { form: text, id: crypto.randomUUID() };
    try {
      const r = await send(sent.current.id);
      sent.current = null;
      return r;
    } catch (e) {
      if (!(e instanceof Failure && LOST.includes(e.code))) sent.current = null;
      throw e;
    }
  };
  /** The question stays open until the answer is there: marks changed behind it would be lost with the draft */
  const hold = async (step: () => Promise<void>) => {
    saving.current = true;
    try {
      await step();
    } finally {
      saving.current = false;
    }
  };
  /** Loads everything again. When that fails, the old marks must not stay as if they were the present ones */
  const again = async () => {
    await reload();
    if (client.getQueryState(queryKey)?.status === "error") void client.resetQueries({ queryKey });
  };
  /** Nothing was saved, and what is on the screen may be old: say so, and show the present one */
  const refused = async (e: unknown, title: string, mine: Marks) => {
    if (e instanceof Failure && STAYS.includes(e.code)) return;
    await again();
    setDraft(null);
    setCorrecting(false);
    setNotice({ is: "REFUSED", title, text: errorText(e), mine });
    setAsk(null);
  };
  const title = t("people.class") + " " + (name ?? q.data ? sectionName((name ?? q.data)!) : "");
  const where = `${title}, ${dayName(on)}`;

  const askSave = (base: Register, marks: Marks, needsReason: boolean, today: string) => {
    const changes: Change[] = base.students
      .map((s) => ({ s, from: base.saved ? (s.mark ?? null) : null, to: markOf(base, marks, s) }))
      .filter((x) => x.from !== x.to);
    openAsk({
      title: t(base.saved && needsReason ? "attendancePanel.correctAsk" : "attendancePanel.saveAsk"),
      text: where,
      fields: (
        <>
          <Changes changes={changes} first={!base.saved} correction={!!base.saved && needsReason} late={(Date.parse(today) - Date.parse(on)) / DAY_MS > TELLS_DAYS} />
          {needsReason && <ReasonField />}
        </>
      ),
      yes: t("attendancePanel.save"),
      said: t("attendancePanel.saved"),
      run: (f) => hold(async () => {
        const form = {
          section_id: id, on, based_on: base.version, marks: changes.map((x) => ({ id: x.s.id, mark: x.to })),
          ...(needsReason && { reason: f.get("reason") as string }),
        };
        try {
          const r = await once(form, (client_id) => get(school.POST("/api/v1/attendance", { body: { ...form, client_id, marked_at: new Date().toISOString() } })));
          await again();
          setDraft(null);
          setCorrecting(false);
          const named = (ids: number[]) => base.students.filter((s) => ids.includes(s.id)).map(who);
          setNotice(r.left_out.length || r.leave_instead.length ? { is: "LEFT_OUT", names: named(r.left_out), instead: named(r.leave_instead) } : null);
        } catch (e) {
          if (e instanceof Failure && LOST.includes(e.code)) setDraft((old) => old && { ...old, lost: true });
          // Midnight has passed since the register was loaded. The next question has the field for it
          if (e instanceof Failure && e.code === "reason_needed" && !needsReason) await again();
          await refused(e, t("attendancePanel.notSaved"), Object.fromEntries(changes.map((x) => [x.s.id, x.to])));
          throw e;
        }
      }),
    });
  };
  const askTakeBack = (version: number) => openAsk({
    title: t("attendancePanel.takeBackAsk"),
    text: where,
    fields: <><p>{t("attendancePanel.takeBackText")}</p><ReasonField /></>,
    yes: t("attendancePanel.takeBack"),
    danger: true,
    said: t("attendancePanel.takenBack"),
    run: (f) => hold(async () => {
      const form = { section_id: id, on, based_on: version, reason: f.get("reason") as string };
      try {
        await once(form, (client_id) => get(school.POST("/api/v1/attendance/take-back", { body: { ...form, client_id } })));
        await again();
        setNotice(null);
      } catch (e) {
        await refused(e, t("attendancePanel.notTakenBack"), {});
        throw e;
      }
    }),
  });

  return (
    <section className="grid min-w-0 gap-4">
      {back}
      <h2 ref={heading} tabIndex={-1} className="text-xl font-bold outline-none">{title}</h2>
      {notice?.is === "LEFT_OUT" && (
        <>
          {notice.names.length > 0 && <NoticeBox title={t("attendancePanel.leftOut")} text={t("attendancePanel.leftOutText")} lines={notice.names} onClose={() => setNotice(null)} />}
          {notice.instead.length > 0 && <NoticeBox title={t("studentLeave.insteadHere")} text={t("studentLeave.insteadText")} lines={notice.instead} onClose={() => setNotice(null)} />}
        </>
      )}
      <Load q={q}>
        {(now) => {
          const base = draft?.base ?? now;
          const marks = draft?.marks ?? {};
          const editing = can === "SAVE" || (can === "WITH_REASON" && correcting);
          const { saved } = base;
          const shown = base.students.map((s) => markOf(base, marks, s));
          const n = (mark: Mark) => shown.filter((m) => m === mark).length;
          // As it was saved: a line that goes while somebody marks would move the list under the mouse
          const without = base.students.filter((s) => !s.mark).length;
          const change = (s: Student, mark: Mark) => setDraft((old) => {
            const from = old ?? { base: now, marks: {} };
            const next = { ...from.marks, [s.id]: mark };
            if (startOf(from.base, s) === mark) delete next[s.id];
            return Object.keys(next).length ? { base: from.base, marks: next } : null;
          });
          const mine = notice?.is === "REFUSED" ? differing(now, notice.mine) : [];
          const putBack = () => {
            if (notice?.is !== "REFUSED") return;
            setDraft({ base: now, marks: Object.fromEntries(mine.map((s) => [s.id, notice.mine[s.id]!])) });
            setCorrecting(can === "WITH_REASON");
            setNotice(null);
          };
          const word = (mark: Mark) => t(`attendance.mark.${mark ?? "NONE"}`);
          return (
            <>
              {notice?.is === "REFUSED" && (
                <NoticeBox
                  title={notice.title} text={notice.text} onClose={() => setNotice(null)}
                  before={mine.length > 0 && t("attendancePanel.differs")}
                  lines={mine.map((s) => t("attendancePanel.yours", { who: who(s), mine: word(notice.mine[s.id]!), now: word(startOf(now, s)) }))}
                >
                  {mine.length > 0 && can !== "NO" && <Button className="h-11" onClick={putBack}>{t("attendancePanel.again")}</Button>}
                </NoticeBox>
              )}
              {saved && (
                <div className="grid gap-2">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="tabular-nums">{t("attendancePanel.savedBy", { who: saved.by, at: when(saved.at) })}</span>
                    {saved.corrected && <Badge variant="outline">{t("attendancePanel.corrected")}</Badge>}
                  </p>
                  <ul className="flex flex-wrap gap-x-5 gap-y-1">
                    {COUNTS.map(([mark]) => <li key={mark}>{word(mark)}: <b className="tabular-nums">{number(n(mark))}</b></li>)}
                  </ul>
                  {without > 0 && <Note>{t("attendancePanel.withoutN", { n: number(without) })}</Note>}
                </div>
              )}
              {!base.students.length ? <Box><Empty title={t("year.noStudents")} /></Box> : !saved && !editing ? (
                <Box>
                  <Empty
                    title={now.closed ? t("attendancePanel.closedDay", { why: whyClosed(now.closed) }) : t("attendancePanel.nobody")}
                    text={can === "NO" && !off && may(me, "MARK_ATTENDANCE") ? t("attendancePanel.onlyOffice") : now.closed && can === "WITH_REASON" ? t("attendancePanel.closedMark") : undefined}
                  >
                    {can === "WITH_REASON" && <Button className="mt-3 h-11" onClick={() => setCorrecting(true)}><Pencil aria-hidden /> {t("attendancePanel.markDay")}</Button>}
                  </Empty>
                </Box>
              ) : (
                <>
                  {saved && can === "NO" && !off && may(me, "MARK_ATTENDANCE") && <Note>{t("attendancePanel.onlyOffice")}</Note>}
                  {saved && can !== "NO" && !correcting && corrects && (
                    <div className="flex flex-wrap gap-2">
                      {can === "WITH_REASON" && <Button className="h-11" onClick={() => setCorrecting(true)}><Pencil aria-hidden /> {t("attendancePanel.correct")}</Button>}
                      {now.version != null && <Button variant="outline" className="h-11" disabled={!!draft} onClick={() => askTakeBack(now.version!)}><Undo2 aria-hidden /> {t("attendancePanel.takeBack")}</Button>}
                    </div>
                  )}
                  {!saved && <p className="rounded-xl bg-black p-5 text-white">{t("attendancePanel.start")}</p>}
                  {editing && <p className="hidden text-sm text-muted-foreground md:block">{t("attendancePanel.keys")}</p>}
                  {/* Not a grid: there the bar could not leave its own row, and would not stay in sight */}
                  <div className="flex min-w-0 flex-col gap-4">
                    <Children students={base.students} marks={shown} changed={marks} onMark={editing ? change : undefined} />
                    {editing && (draft || !saved || correcting) && (
                      <div className="sticky bottom-3 z-10 flex flex-wrap items-center gap-3 rounded-xl bg-black p-3 pl-5 text-white">
                        <p role="status" className="flex flex-1 flex-wrap gap-x-5 font-semibold tabular-nums">
                          <span>{t("attendancePanel.absentN", { n: number(n("ABSENT")) })}</span>
                          {draft && <span>{t("attendancePanel.changedN", { n: number(Object.keys(marks).length) })}</span>}
                        </p>
                        {correcting && (
                          <Button variant="outline" className="h-11 text-black" onClick={() => leave(() => { setDraft(null); setCorrecting(false); })}>{t("app.cancel")}</Button>
                        )}
                        <Button className="h-11" disabled={!draft && !!saved} onClick={() => askSave(base, marks, can === "WITH_REASON", now.today)}>{t("attendancePanel.save")}</Button>
                      </div>
                    )}
                  </div>
                </>
              )}
            </>
          );
        }}
      </Load>
      <AskDialog
        ask={ask} onClose={() => { if (!saving.current) setAsk(null); }}
        // The button that opened it is gone after saving
        finalFocus={() => (opener.current?.isConnected ? (opener.current as HTMLElement) : heading.current)}
      />
      <AskLeave unsaved={!!draft} />
    </section>
  );
}

export function NoticeBox({ title, text, before, lines, onClose, children }: { title: string; text: string; before?: string | false; lines: string[]; onClose: () => void; children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="grid gap-3 rounded-xl bg-black p-5 break-words text-white">
      <div>
        <p className="text-lg font-bold">{title}</p>
        <p>{text}</p>
      </div>
      {before && <p className="font-semibold">{before}</p>}
      {lines.length > 0 && <ul className="grid list-disc gap-1 pl-5">{lines.map((x) => <li key={x}>{x}</li>)}</ul>}
      <div className="flex flex-wrap gap-2">
        {children}
        <Button variant="outline" className="h-11 text-black" onClick={onClose}>{t("app.close")}</Button>
      </div>
    </div>
  );
}

export function ReasonField() {
  const { t } = useTranslation();
  return <Field label={`${t("parents.reason")} *`} help={t("parents.reasonHelp")} name="reason" maxLength={REASON_MAX} autoComplete="off" required />;
}

/** In the question before saving: what changes, and which parents get a message. `first`: nobody has marked the day yet. A correction can also be about a child who has left since. */
function Changes({ changes, first, correction, late }: { changes: Change[]; first: boolean; correction: boolean; late: boolean }) {
  const { t } = useTranslation();
  const word = (mark: Mark) => t(`attendance.mark.${mark ?? "NONE"}`);
  const list = first ? changes.filter((x) => x.to !== "PRESENT") : changes;
  const absent = changes.filter((x) => x.to === "ABSENT").length;
  const undone = changes.filter((x) => x.from === "ABSENT").length;
  const told = late ? "newAbsentLate" : correction ? "newAbsentCorrected" : "newAbsent";
  return (
    <>
      {list.length > 0 ? (
        <ul tabIndex={0} className="grid max-h-72 gap-1.5 overflow-y-auto rounded-lg border p-3 break-words">
          {list.map(({ s, from, to }) => <li key={s.id}>{who(s)}: <b>{first ? word(to) : `${word(from)} → ${word(to)}`}</b></li>)}
        </ul>
      ) : changes.length > 0 && <p>{t("attendancePanel.allPresent")}</p>}
      <div className="grid gap-1.5">
        <Note>{absent ? t(`attendancePanel.${told}`, { n: number(absent) }) : t("attendancePanel.noNewAbsent")}</Note>
        {undone > 0 && <Note>{t("attendancePanel.undone", { n: number(undone) })}</Note>}
      </div>
    </>
  );
}

// ── The children ────────────────────────────────────────────────────────────

// Wide enough for the six marks beside the name. Each child is a grid of its own, so no column may depend on what is in it
const COLUMNS = "@4xl:grid-cols-[3.5rem_minmax(10rem,1fr)_minmax(0,43rem)]";

/** On a line of a list: 1 to 5 choose a mark, and the keyboard goes on to the next line. */
export function markKey(e: KeyboardEvent<HTMLLIElement>, onMark: (mark: Mark) => void) {
  const mark = MARKS[Number(e.key) - 1];
  if (!mark || e.ctrlKey || e.altKey || e.metaKey) return;
  e.preventDefault();
  onMark(mark);
  // Somebody on leave has nothing to choose
  let next = e.currentTarget.nextElementSibling;
  while (next && !next.querySelector("input:checked")) next = next.nextElementSibling;
  next?.querySelector<HTMLInputElement>("input:checked")?.focus();
}

/** Without `onMark` it only shows. */
function Children({ students, marks, changed, onMark }: { students: Student[]; marks: Mark[]; changed: Marks; onMark?: (s: Student, mark: Mark) => void }) {
  const { t } = useTranslation();
  const word = (mark: Mark) => t(`attendance.mark.${mark ?? "NONE"}`);
  return (
    <div className="@container min-w-0 rounded-xl border">
      <div className={cn("hidden gap-x-4 rounded-t-xl border-b bg-secondary px-4 py-3 font-semibold @4xl:grid", COLUMNS)} aria-hidden>
        <span>{t("people.roll")}</span><span>{t("people.name")}</span><span>{t("attendancePanel.mark")}</span>
      </div>
      <ul className="divide-y">
        {students.map((s, i) => {
          const mark = marks[i]!;
          return (
            <li
              key={s.id} onKeyDown={onMark && ((e) => markKey(e, (m) => onMark(s, m)))}
              className={cn("grid items-center gap-x-4 gap-y-2 px-4 py-2.5", onMark ? "grid-cols-[2.5rem_minmax(0,1fr)]" : "grid-cols-[2.5rem_minmax(0,1fr)_auto]", COLUMNS)}
            >
              <span className="text-base tabular-nums">{s.roll_no}</span>
              <div className="min-w-0 break-words">
                <p className="text-base font-semibold">{localName(s)}</p>
                <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground tabular-nums">
                  <span>{s.student_id}</span>
                  {s.on_leave && <span className="font-semibold text-foreground">{t("studentLeave.approved")}</span>}
                  {s.id in changed && <span className="font-semibold text-foreground">{t("year.notSaved")}</span>}
                </p>
              </div>
              {onMark ? (
                <div role="radiogroup" aria-label={who(s)} className="col-span-2 flex flex-wrap gap-1.5 @4xl:col-span-1">
                  {[...MARKS, null].map((m) => (
                    <label
                      key={m}
                      className={cn(
                        "flex min-h-11 cursor-pointer items-center gap-1.5 rounded-lg border border-input px-2.5 text-sm font-medium has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring",
                        m === "ABSENT" ? "has-checked:border-primary has-checked:bg-primary has-checked:text-white" : "has-checked:border-black has-checked:bg-black has-checked:text-white",
                      )}
                    >
                      <input
                        type="radio" name={`mark-${s.id}`} checked={mark === m} onChange={() => onMark(s, m)}
                        className={cn("size-4 scroll-mt-24 scroll-mb-28 cursor-[inherit] outline-none", m === "ABSENT" ? "accent-black" : "accent-primary")}
                      />
                      {word(m)}
                    </label>
                  ))}
                </div>
              ) : mark === "PRESENT" ? <span>{word(mark)}</span> : (
                <Badge variant={mark === "ABSENT" ? "default" : "outline"} className="h-7 px-3 text-sm">{word(mark)}</Badge>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
