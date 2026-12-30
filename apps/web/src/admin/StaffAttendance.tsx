import { addMonths, dayText, isFound, isLost, isOnLeave, monthText, staffChanges, staffCounts, staffDiffering, staffMark, staffOffers, staffStart, whyClosed, withStaffMark, type StaffChange, type StaffDay, type StaffDayRow, type StaffMarks } from "@vidya/shared";
import { keepPreviousData, useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Pencil } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { Failure, get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { AskLeave, leave } from "@/common/AskLeave";
import { DataTable, Heading, SearchBox, type Columns } from "@/common/DataTable";
import { Note, today as todayHere } from "@/common/modules";
import { Empty, FormError, Load, Spinner } from "@/common/states";
import { Views } from "@/common/Views";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { errorText, localName, number, when } from "@/i18n";
import { cn } from "@/lib/utils";
import { Box, DayBar, isDay, MARKS, markKey, NoticeBox, ReasonField, useDayName, type Mark } from "./Attendance";
import { may, orNothing, useMe, useReload, uses } from "./session";

type MonthRow = Schema["StaffMonthRow"];

/** The server has no day before it */
const FIRST = "2000-01-01";
const VIEWS = ["day", "month"] as const;
const COUNTED = { PRESENT: "present", ABSENT: "absent", LATE: "late", HALF_DAY: "half_day", LEAVE: "leave" } as const;
/** In the month those who came stand together */
const IN_MONTH = ["PRESENT", "LATE", "HALF_DAY", "ABSENT", "LEAVE"] as const;

/** After any other answer the day is not what it was, and the notice above the list says so */
const staysOpen = (e: unknown) => isLost(e) || (e instanceof Failure && ["reason_needed", "no_staff_marked"].includes(e.code));
const who = (p: StaffDayRow) => `${p.name} (${p.login_id})`;
/** What a save of these sends */
const sentMarks = (d: StaffDay, marks: StaffMarks): StaffMarks => Object.fromEntries(staffChanges(d, marks).map((x) => [x.person.user_id, x.to]));

function useRoles() {
  const { t } = useTranslation();
  return (p: Pick<StaffDayRow, "roles">) => p.roles.map((r) => t(`role.${r}`)).join(", ");
}

// ── The page: everybody on one day, or a month in numbers ───────────────────

export function StaffAttendancePage() {
  const { t } = useTranslation();
  const off = !uses(useMe(), "STAFF_ATTENDANCE");
  const [params] = useSearchParams();
  const [search, setSearch] = useState("");
  const view = params.get("view") === "month" ? "month" : "day";
  return (
    <>
      <Heading title={t("nav.staffAttendance")} />
      {off && <p className="rounded-xl bg-black p-5 text-white">{t("moduleOff.look")}</p>}
      <Views label={t("staffPanel.views")} now={view} of={VIEWS.map((v) => ({ view: v, text: t(`staffPanel.${v}`) }))} />
      {view === "month" ? <MonthView off={off} search={search} onSearch={setSearch} /> : <DayView off={off} search={search} onSearch={setSearch} />}
    </>
  );
}

const loadDay = (on?: string): Promise<StaffDay> => get(school.GET("/api/v1/staff-attendance", { params: { query: { on } } }));
const saveDay = (body: Schema["SaveStaffDay"]) => get(school.POST("/api/v1/staff-attendance", { body }));

type ViewProps = { off: boolean; search: string; onSearch: (text: string) => void };
type DayQuery = UseQueryResult<StaffDay | null>;
const dayKey = (on: string | undefined, off: boolean) => ["admin", "staff-attendance", "day", on ?? "today", off];

function DayView({ off, ...search }: ViewProps) {
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const asked = params.get("on");
  const on = isDay(asked) ? asked : undefined;
  const q = useQuery({
    queryKey: dayKey(on, off),
    queryFn: async () => {
      const d = await loadDay(on).catch(orNothing<StaffDay | null>(off, null));
      // The page goes on to the address of this day, and has it already
      if (d && !on) client.setQueryData(dayKey(d.on, off), d);
      return d;
    },
    // The buttons for the day need to know today also while another day loads
    placeholderData: keepPreviousData,
  });
  // The day always stands in the address: left open over night the page must not turn into the next day
  if (!on && q.data && !q.isPlaceholderData) return <Navigate to={`?on=${q.data.on}`} replace />;
  const today = q.data?.today ?? todayHere();
  return (
    <>
      <DayBar on={on ?? today} today={today} start={FIRST} onGo={(at) => setParams({ on: at }, { replace: true })} />
      {on ? <OneDay key={on} on={on} off={off} q={q} {...search} /> : <Load q={q}>{() => <Nothing />}</Load>}
    </>
  );
}

function Nothing() {
  const { t } = useTranslation();
  return <Box><Empty title={t("staffPanel.nothing")} /></Box>;
}

// ── One day ─────────────────────────────────────────────────────────────────

/** Said above the list after a save that was not taken */
type Refused = { text: string; mine: StaffMarks };

function OneDay({ on, off, q, search, onSearch }: ViewProps & { on: string; q: DayQuery }) {
  const { t } = useTranslation();
  const where = useDayName()(on);
  const roles = useRoles();
  const me = useMe();
  const client = useQueryClient();
  const reload = useReload();
  // `marks`: only what differs from `base`, the day it was made from
  const [draft, setDraft] = useState<{ base: StaffDay; marks: StaffMarks } | null>(null);
  const [correcting, setCorrecting] = useState(false);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<Element | null>(null);
  const saving = useRef(false);
  /** No answer came to the last try, so nobody knows whether it was saved */
  const lost = useRef(false);

  const queryKey = dayKey(on, off);
  const now = q.isPlaceholderData ? undefined : (q.data ?? undefined);
  const can = off || !now ? "NO" : now.may;
  const marksIt = may(me, "MARK_STAFF_ATTENDANCE") && !off;

  /** Loads everything again. When that fails, the old marks must not stay as if they were the present ones */
  const again = async () => {
    await reload();
    if (client.getQueryState(queryKey)?.status === "error") void client.resetQueries({ queryKey });
  };
  const close = (next: Refused | null) => {
    setDraft(null);
    setCorrecting(false);
    setRefused(next);
  };
  const save = async (base: StaffDay, marks: StaffMarks, reason?: string) => {
    const mine = sentMarks(base, marks);
    const body = { on, based_on: base.version, marks: Object.entries(mine).map(([id, mark]) => ({ user_id: Number(id), mark })), reason };
    const before = lost.current;
    try {
      await saveDay(body);
      lost.current = false;
      await again();
    } catch (e) {
      lost.current = isLost(e);
      const code = e instanceof Failure ? e.code : "";
      if (lost.current || code === "no_staff_marked") throw e;
      await again();
      // Midnight has passed since the day was loaded: the same marks can still be saved, now with a reason
      if (code === "reason_needed") {
        setCorrecting(true);
        throw e;
      }
      const there = client.getQueryData<StaffDay | null>(queryKey);
      // The try before this one has arrived after all, only its answer was lost
      const arrived = before && code === "attendance_changed" && !!there && !staffDiffering(there, mine).length;
      if (!arrived) {
        close({ text: errorText(e), mine });
        setAsk(null);
        throw e;
      }
    }
    close(null);
  };
  const m = useMutation({
    mutationFn: ({ base, marks }: { base: StaffDay; marks: StaffMarks }) => save(base, marks),
    // The button that was pressed is gone after saving
    onSuccess: () => { toast.success(t("attendancePanel.saved")); heading.current?.focus({ preventScroll: true }); },
  });

  // Somebody else has saved this day, or it cannot be changed any more. Not while the own save is on its way: what it changes comes back as a newer day too
  if (draft && now && !ask && !m.isPending) {
    const newer = now.version !== draft.base.version;
    if (newer || can === "NO") {
      const code = newer ? "attendance_changed" : off ? "module_off" : marksIt ? "staff_day_too_old" : "forbidden";
      // When all of it stands there now, nothing is lost and there is nothing to say
      close(newer && !staffDiffering(now, draft.marks).length ? null : { text: t(`error.${code}`), mine: { ...refused?.mine, ...draft.marks } });
    } else if (can === "WITH_REASON" && !correcting) setCorrecting(true);
  }

  const askReason = (base: StaffDay, marks: StaffMarks) => {
    m.reset();
    opener.current = document.activeElement;
    setAsk({
      title: t(base.saved ? "attendancePanel.correctAsk" : "attendancePanel.saveAsk"),
      text: where,
      fields: <><Changes d={base} changes={staffChanges(base, marks)} /><ReasonField /></>,
      yes: t("attendancePanel.save"),
      said: t("attendancePanel.saved"),
      // The question stays open until the answer is there: marks changed behind it would be lost with the draft
      run: async (f) => {
        saving.current = true;
        try {
          await save(base, marks, f.get("reason") as string);
        } finally {
          saving.current = false;
        }
      },
    });
  };

  return (
    <section className="grid min-w-0 gap-4">
      <h2 ref={heading} tabIndex={-1} className="sr-only">{where}</h2>
      {q.isPlaceholderData ? <Spinner /> : (
        <Load q={q}>
          {(now) => {
            if (!now) return <Nothing />;
            const base = draft?.base ?? now;
            const marks = draft?.marks ?? {};
            const { saved, closed } = base;
            const editing = can === "SAVE" || (can === "WITH_REASON" && correcting);
            const word = (mark: Mark) => t(`attendance.mark.${mark ?? "NONE"}`);
            const all = staffCounts(base, marks);
            // As it was saved: a line that goes while somebody marks would move the list under the mouse
            const without = base.people.filter((p) => !p.mark && !isOnLeave(p)).length;
            const found = base.people.filter((p) => isFound(p, roles(p), search));
            const changes = staffChanges(base, marks);
            const change = (p: StaffDayRow, mark: Mark) => {
              if (m.isPending || (mark && !staffOffers(base, p).includes(mark))) return;
              if (m.isError) m.reset();
              setDraft((old) => {
                const from = old ?? { base: now, marks: {} };
                const next = withStaffMark(from.base, from.marks, p, mark);
                return Object.keys(next).length ? { base: from.base, marks: next } : null;
              });
            };
            const mine = refused ? staffDiffering(now, refused.mine) : [];
            // Not for somebody whose leave was approved in the meantime
            const possible = mine.filter((p) => { const mark = refused!.mine[p.user_id]!; return mark ? staffOffers(now, p).includes(mark) : !isOnLeave(p); });
            const putBack = () => {
              setDraft({ base: now, marks: Object.fromEntries(possible.map((p) => [p.user_id, refused!.mine[p.user_id]!])) });
              setCorrecting(can === "WITH_REASON");
              setRefused(null);
            };
            return (
              <>
                {refused && (
                  <NoticeBox
                    title={t("attendancePanel.notSaved")} text={refused.text} onClose={() => setRefused(null)}
                    before={mine.length > 0 && t("attendancePanel.differs")}
                    lines={mine.map((p) => t("attendancePanel.yours", { who: who(p), mine: word(refused.mine[p.user_id]!), now: isOnLeave(p) ? t("attendance.mark.LEAVE") : word(staffStart(now, p)) }))}
                  >
                    {possible.length > 0 && can !== "NO" && <Button className="h-11" onClick={putBack}>{t("attendancePanel.again")}</Button>}
                  </NoticeBox>
                )}
                {saved && (
                  <div className="grid gap-2">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="tabular-nums">{t("attendancePanel.savedBy", { who: saved.by, at: when(saved.at) })}</span>
                      {saved.corrected && <Badge variant="outline">{t("attendancePanel.corrected")}</Badge>}
                    </p>
                    <Counts n={all} />
                    {closed && <Note>{t("attendancePanel.closedDay", { why: whyClosed(closed) })}</Note>}
                    {without > 0 && <Note>{t("staffPanel.withoutN", { n: number(without) })}</Note>}
                  </div>
                )}
                {!base.people.length ? <Box><Empty title={t("staffPanel.nobodyHere")} /></Box> : !saved && !editing ? (
                  <Box>
                    <Empty
                      title={closed ? t("attendancePanel.closedDay", { why: whyClosed(closed) }) : t("attendancePanel.nobody")}
                      text={can === "NO" && marksIt ? t("error.staff_day_too_old") : undefined}
                    >
                      {can === "WITH_REASON" && <Button className="mt-3 h-11" onClick={() => setCorrecting(true)}><Pencil aria-hidden /> {t("attendancePanel.markDay")}</Button>}
                    </Empty>
                  </Box>
                ) : (
                  <>
                    {saved && can === "NO" && marksIt && <Note>{t("error.staff_day_too_old")}</Note>}
                    {saved && can === "WITH_REASON" && !correcting && (
                      <Button className="h-11 justify-self-start" onClick={() => setCorrecting(true)}><Pencil aria-hidden /> {t("attendancePanel.correct")}</Button>
                    )}
                    {!saved && <p className="rounded-xl bg-black p-5 text-white">{closed ? t("staffPanel.closedStart", { why: whyClosed(closed) }) : t(base.has_leave ? "staffPanel.startLeave" : "attendancePanel.start")}</p>}
                    <SearchBox label={t("staffPanel.search")} first={search} onSearch={onSearch} />
                    {editing && <p className="hidden text-sm text-muted-foreground md:block">{t(base.has_leave ? "staffPanel.keysLeave" : "staffPanel.keys")}</p>}
                    {/* Not a grid: there the bar could not leave its own row, and would not stay in sight */}
                    <div className="flex min-w-0 flex-col gap-4">
                      {found.length ? <People people={found} markOf={(p) => staffMark(base, marks, p)} offers={(p) => staffOffers(base, p)} changed={marks} onMark={editing ? change : undefined} />
                        : <Box><Empty title={t("people.none")} /></Box>}
                      {editing && (draft || !saved || correcting) && (
                        <div className="sticky bottom-3 z-10 grid gap-2">
                          {staysOpen(m.error) && (
                            <div className="grid gap-1 rounded-xl border border-black bg-white p-4">
                              <FormError error={m.error} />
                              {isLost(m.error) && <p className="font-semibold">{t("homework.lost")}</p>}
                            </div>
                          )}
                          <div className="flex flex-wrap items-center gap-3 rounded-xl bg-black p-3 pl-5 text-white">
                            <div className="grid flex-1 basis-60 gap-1">
                              <Counts n={all} />
                              <p role="status" className="font-semibold tabular-nums empty:hidden">{draft && t("attendancePanel.changedN", { n: number(Object.keys(marks).length) })}</p>
                            </div>
                            {correcting && (
                              <Button variant="outline" className="h-11 text-black" disabled={m.isPending} onClick={() => leave(() => close(null))}>{t("app.cancel")}</Button>
                            )}
                            <Button className="h-11" disabled={!changes.length || m.isPending} onClick={() => (can === "WITH_REASON" ? askReason(base, marks) : m.mutate({ base, marks }))}>
                              {m.isPending ? t("app.loading") : t("attendancePanel.save")}
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </>
            );
          }}
        </Load>
      )}
      <AskDialog
        ask={ask} onClose={() => { if (!saving.current) setAsk(null); }}
        // The button that opened it is gone after saving
        finalFocus={() => (opener.current?.isConnected ? (opener.current as HTMLElement) : heading.current)}
      />
      <AskLeave unsaved={!!draft} />
    </section>
  );
}

/** How many have each mark. Nobody without one is not worth a word. */
function Counts({ n }: { n: ReturnType<typeof staffCounts> }) {
  const { t } = useTranslation();
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-1">
      {([...MARKS, "NONE"] as const).map((mark) => (mark !== "NONE" || n.NONE > 0) && <li key={mark}>{t(`attendance.mark.${mark}`)}: <b className="tabular-nums">{number(n[mark])}</b></li>)}
    </ul>
  );
}

/** In the question before saving. On the first save of an ordinary day only those who were not simply present. */
function Changes({ d, changes }: { d: StaffDay; changes: StaffChange[] }) {
  const { t } = useTranslation();
  const word = (mark: Mark) => t(`attendance.mark.${mark ?? "NONE"}`);
  const list = changes.filter((x) => x.to !== staffStart(d, x.person));
  if (!list.length) return <p>{t("attendancePanel.allPresent")}</p>;
  return (
    <ul tabIndex={0} className="grid max-h-72 gap-1.5 overflow-y-auto rounded-lg border p-3 break-words">
      {list.map(({ person, from, to }) => <li key={person.user_id}>{who(person)}: <b>{d.saved ? `${word(from)} → ${word(to)}` : word(to)}</b></li>)}
    </ul>
  );
}

// ── The people ──────────────────────────────────────────────────────────────

/** Name, ID, and what this person does here */
function Person({ p, children }: { p: Pick<StaffDayRow, "name" | "login_id" | "job_title" | "roles" | "is_active">; children?: ReactNode }) {
  const { t } = useTranslation();
  const roles = useRoles();
  return (
    <div className="min-w-0 break-words whitespace-normal">
      <p className="text-base font-semibold">{p.name}</p>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
        <span className="tabular-nums">{p.login_id}</span>
        <span className="min-w-0">{p.job_title || roles(p)}</span>
        {!p.is_active && <Badge variant="destructive">{t("staffPanel.blocked")}</Badge>}
        {children}
      </p>
    </div>
  );
}

// Each line is a grid of its own, so no column may depend on what is in it
const COLUMNS = "@3xl:grid-cols-[minmax(10rem,1fr)_minmax(0,35rem)]";

/** Without `onMark` it only shows. */
function People({ people, markOf, offers, changed, onMark }: {
  people: StaffDayRow[]; markOf: (p: StaffDayRow) => Mark; offers: (p: StaffDayRow) => Schema["Mark"][]; changed: StaffMarks; onMark?: (p: StaffDayRow, mark: Mark) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="@container min-w-0 rounded-xl border">
      <ul className="divide-y">
        {people.map((p) => {
          const mark = markOf(p);
          // With approved leave only while the part Staff leave is off
          const marks = onMark ? offers(p) : [];
          const word = t(`attendance.mark.${mark ?? "NONE"}`);
          return (
            <li
              key={p.user_id} onKeyDown={onMark && ((e) => markKey(e, (x) => onMark(p, x)))}
              className={cn("grid items-center gap-x-4 gap-y-2 px-4 py-2.5", !marks.length && "grid-cols-[minmax(0,1fr)_auto]", COLUMNS)}
            >
              <Person p={p}>
                {p.user_id in changed && <span className="font-semibold text-foreground">{t("year.notSaved")}</span>}
                {p.leave && <OnLeave leave={p.leave} whole={marks.length > 0} />}
              </Person>
              {onMark && marks.length > 0 ? <MarkChoice p={p} mark={mark} offers={marks} onMark={(x) => onMark(p, x)} />
                : isOnLeave(p) ? <Badge variant="outline" className="h-7 border-black px-3 text-sm">{t("attendance.mark.LEAVE")}</Badge>
                : mark === "PRESENT" ? <span>{word}</span> : <Badge variant={mark === "ABSENT" ? "default" : "outline"} className="h-7 px-3 text-sm">{word}</Badge>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Approved leave of this day: which half (`whole`: also that it is the whole day), and for those who may see it the kind, which leads to the leave itself. */
function OnLeave({ leave, whole }: { leave: NonNullable<StaffDayRow["leave"]>; whole: boolean }) {
  const { t } = useTranslation();
  return (
    <span className="flex basis-full flex-wrap items-center gap-x-3 text-foreground">
      {(leave.half || whole) && <b>{t("attendance.mark.LEAVE")}: {t(leave.half ? `leave.half.${leave.half}` : "leave.whole")}</b>}
      {leave.about.map((x) => (
        <Link key={x.leave_id} to={`/admin/staff-leave?id=${x.leave_id}`} title={x.reason} className="inline-flex min-h-8 items-center font-medium underline underline-offset-4 hover:text-primary">
          {localName({ name: x.type_name, name_hi: x.type_name_hi })}
        </Link>
      ))}
    </span>
  );
}

/** The marks side by side, each with its sign over the word. Radio buttons, so the arrow keys work. Without a mark stands last and stays quiet. */
function MarkChoice({ p, mark, offers, onMark }: { p: StaffDayRow; mark: Mark; offers: Schema["Mark"][]; onMark: (mark: Mark) => void }) {
  const { t } = useTranslation();
  return (
    <div role="radiogroup" aria-label={who(p)} className={cn("grid min-w-0 gap-1.5", offers.length === 3 ? "grid-cols-4" : offers.length === 4 ? "grid-cols-3 @lg:grid-cols-5" : "grid-cols-3 @lg:grid-cols-6")}>
      {[...offers, null].map((x) => (
        <label
          key={x}
          className={cn(
            "relative flex min-h-13 min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-input px-1 py-1.5 text-center text-[13px] leading-tight font-medium has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring",
            x === null ? "has-checked:border-2 has-checked:border-dashed has-checked:border-black has-checked:font-bold"
              : x === "ABSENT" ? "has-checked:border-primary has-checked:bg-primary has-checked:text-white" : "has-checked:border-black has-checked:bg-black has-checked:text-white",
          )}
        >
          <input
            type="radio" name={`mark-${p.user_id}`} checked={mark === x} onChange={() => onMark(x)}
            className="absolute inset-0 size-full scroll-mt-24 scroll-mb-40 cursor-[inherit] opacity-0"
          />
          <span aria-hidden className="text-base leading-none font-bold">{t(`attendance.sign.${x ?? "NONE"}`)}</span>
          <span className="max-w-full break-words">{t(`attendance.mark.${x ?? "NONE"}`)}</span>
        </label>
      ))}
    </div>
  );
}

// ── One month ───────────────────────────────────────────────────────────────

function MonthView({ off, search, onSearch }: ViewProps) {
  const { t } = useTranslation();
  const roles = useRoles();
  const [params, setParams] = useSearchParams();
  const asked = params.get("month") ?? "";
  /** Empty: this month, which the server knows best */
  const month = /^2\d{3}-(0[1-9]|1[0-2])$/.test(asked) ? asked : undefined;
  const q = useQuery({
    queryKey: ["admin", "staff-attendance", "month", month ?? "now", off],
    queryFn: () => get(school.GET("/api/v1/staff-attendance/month", { params: { query: { month } } })).catch(orNothing<Schema["StaffMonth"] | null>(off, null)),
    placeholderData: keepPreviousData,
  });
  const last = (q.data?.today ?? todayHere()).slice(0, 7);
  const shown = month ?? last;
  const go = (by: number) => setParams({ view: "month", month: addMonths(shown, by) }, { replace: true });
  const count = (n: number) => <span className={cn("tabular-nums", n ? "font-semibold" : "text-muted-foreground")}>{number(n)}</span>;
  const columns: Columns<MonthRow> = [
    {
      id: "name", header: t("people.name"),
      cell: ({ row: { original: p } }) => (
        <div className="w-56 sm:w-72">
          <Person p={p}>
            {p.joined_on && p.joined_on.slice(0, 7) === shown && <Badge variant="outline">{t("staffPanel.since", { day: dayText(p.joined_on) })}</Badge>}
            {p.left_on && <Badge variant="outline">{t("people.lastDayOn", { day: dayText(p.left_on) })}</Badge>}
          </Person>
        </div>
      ),
    },
    ...IN_MONTH.map((mark) => ({ id: mark, header: t(`attendance.mark.${mark}`), cell: ({ row }: { row: { original: MonthRow } }) => count(row.original.counts[COUNTED[mark]]) })),
    { id: "open", header: t("staffPanel.open"), cell: ({ row }) => count(row.original.open) },
  ];
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" size="icon" className="size-11" aria-label={t("attendance.monthBefore")} disabled={shown <= FIRST.slice(0, 7)} onClick={() => go(-1)}><ChevronLeft aria-hidden /></Button>
        <p role="status" className="min-w-48 text-center text-xl font-bold tabular-nums">{monthText(shown)}</p>
        <Button variant="outline" size="icon" className="size-11" aria-label={t("attendance.monthAfter")} disabled={shown >= last} onClick={() => go(1)}><ChevronRight aria-hidden /></Button>
      </div>
      {q.isPlaceholderData ? <Spinner /> : (
        <Load q={q}>
          {(d) => {
            if (!d) return <Nothing />;
            if (!d.people.length) return <Box><Empty title={t("staffPanel.nobodyInMonth")} /></Box>;
            const found = d.people.filter((p) => isFound(p, roles(p), search));
            return (
              <>
                <SearchBox label={t("staffPanel.search")} first={search} onSearch={onSearch} />
                {found.length ? <DataTable columns={columns} rows={found} id={(p) => p.user_id} /> : <Box><Empty title={t("people.none")} /></Box>}
                <p className="text-sm text-muted-foreground">{t("staffPanel.openText")}</p>
              </>
            );
          }}
        </Load>
      )}
    </>
  );
}
