import { addDays, addMonths, dayText, entriesIn, localTitle, monthGrid, monthText, weekdayText, weekdays } from "@vidya/shared";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Check, ChevronLeft, ChevronRight, Minus, Pencil, Plus, Star, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router";
import { get, school, type Schema } from "@/api";
import { AskDialog, type Ask } from "@/common/AskDialog";
import { DataTable, Heading, type Columns } from "@/common/DataTable";
import { Choice, Field, SelectField } from "@/common/fields";
import { Note } from "@/common/modules";
import { Empty, Load, Spinner } from "@/common/states";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelectOption } from "@/components/ui/native-select";
import { number } from "@/i18n";
import { cn } from "@/lib/utils";
import { NoticeBox } from "./Attendance";
import { may, useMe, useReload, uses } from "./session";

type Calendar = Schema["SchoolCalendar"];
type Entry = Schema["CalendarEntry"];
type Often = Schema["DaysOff"];

const KINDS = ["HOLIDAY", "SCHOOL_DAY", "EVENT"] as const;
const OFTEN = ["NEVER", "EVERY", "SECOND", "SECOND_AND_FOURTH", "FIRST_AND_THIRD"] as const satisfies readonly Often[];
const NAME_MAX = 100;
const ARROWS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

const dayName = (on: string) => `${weekdayText(on)} ${dayText(on)}`;
/** 1 January 2024 was a Monday */
const weekday = (i: number) => weekdayText(addDays("2024-01-01", i));
const cellId = (on: string) => `day-${on}`;

// ── What is on a day ────────────────────────────────────────────────────────

type Look = { holiday?: boolean; dayOff?: boolean; partly?: boolean; opened?: boolean; event?: boolean };

/** The server says when the whole school is closed, and when some classes are */
function dayOf(d: Calendar) {
  const closed = new Map(d.closed.map((x) => [x.on, x]));
  const partly = new Set(d.partly);
  return (on: string): Look & { entries: Entry[] } => {
    const entries = entriesIn(d.entries, on, on);
    const of = (kind: Entry["kind"]) => entries.filter((e) => e.kind === kind);
    const off = closed.get(on);
    return {
      entries,
      holiday: !!off?.entry_id,
      dayOff: !!off && !off.entry_id,
      partly: partly.has(on),
      opened: of("SCHOOL_DAY").length > 0,
      event: of("EVENT").length > 0,
    };
  };
}

/** Told apart by fill, border and sign, so that nobody needs to see a colour. */
function Cell({ look: { holiday, dayOff, partly, opened, event }, n, today }: { look: Look; n?: string; today?: boolean }) {
  return (
    <span
      aria-hidden className={cn(
        "flex h-11 w-full flex-col items-center justify-center rounded-lg border border-transparent text-base leading-none tabular-nums",
        holiday && "bg-black font-bold text-white", partly && "border-2 border-b-[6px] border-black font-bold",
      )}
    >
      <span className={cn("grid h-6 min-w-6 place-items-center", today && "rounded-full bg-primary font-bold text-white")}>{n}</span>
      <span className="flex h-3 gap-0.5 empty:hidden [&>svg]:size-3 [&>svg]:stroke-[4]">
        {dayOff && <Minus />}
        {opened && <Check />}
        {event && <Star className={cn("fill-current", !holiday && "text-primary")} />}
      </span>
    </span>
  );
}

// ── The page: one school year ───────────────────────────────────────────────

export function CalendarPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const year = Number(params.get("year")) || undefined;
  const q = useQuery({
    queryKey: ["admin", "calendar", year ?? "current"],
    queryFn: () => get(school.GET("/api/v1/calendar", { params: { query: { year } } })),
    // The list of years stays while another one loads
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <Heading title={t("nav.calendar")}>
        {q.data && (
          <div className="w-full sm:w-60">
            <SelectField label={t("calendarPanel.year")} value={year ?? q.data.year.id} onChange={(e) => setParams({ year: e.target.value }, { replace: true })}>
              {q.data.years.map((y) => <NativeSelectOption key={y.id} value={y.id}>{y.is_current ? t("calendarPanel.current", { year: y.name }) : y.name}</NativeSelectOption>)}
            </SelectField>
          </div>
        )}
      </Heading>
      {q.isPlaceholderData ? <Spinner /> : <Load q={q}>{(d) => <Year key={d.year.id} d={d} />}</Load>}
    </>
  );
}

function Year({ d }: { d: Calendar }) {
  const { t } = useTranslation();
  const me = useMe();
  const reload = useReload();
  const { year } = d;
  const over = year.starts_on < (d.years.find((y) => y.is_current)?.starts_on ?? "");
  const changes = may(me, "CHANGE_CALENDAR") && !over;
  const inYear = (on: string) => (on < year.starts_on ? year.starts_on : on > year.ends_on ? year.ends_on : on);
  const [picked, setPicked] = useState(inYear(d.today));
  const [ask, setAsk] = useState<Ask | null>(null);
  const [notice, setNotice] = useState<Schema["SavedEntry"] | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<Element | null>(null);
  const said = useRef<HTMLDivElement>(null);
  // It stands on top, perhaps out of sight. Behind an open box the page does not move
  useEffect(() => {
    if (notice && !ask) said.current?.scrollIntoView();
  }, [notice, ask]);
  const openAsk = (a: Ask) => {
    setNotice(null);
    opener.current = document.activeElement;
    setAsk(a);
  };

  const askEntry = (e?: Entry, on?: string) => openAsk({
    title: e ? t("calendarPanel.changeAsk", { name: localTitle(e) }) : t("calendarPanel.add"),
    fields: <EntryFields d={d} e={e} on={on} />,
    said: t("calendarPanel.saved"),
    run: async (f) => {
      const text = (name: string) => f.get(name) as string;
      const body = {
        kind: text("kind") as Entry["kind"], title: text("title"), title_hi: text("title_hi") || null,
        from_date: text("from"), to_date: text("to"), classes: f.getAll("class").map(Number), tell: f.has("tell"),
      };
      const r = await get(e
        ? school.PUT("/api/v1/calendar/{id}", { params: { path: { id: e.id } }, body })
        : school.POST("/api/v1/calendar", { body }));
      await reload();
      setPicked(body.from_date);
      if (r.told || r.marked) setNotice(r);
    },
  });
  const askRemove = (e: Entry) => openAsk({
    title: t("calendarPanel.removeAsk", { name: localTitle(e) }), text: t("calendarPanel.removeText"),
    yes: t("calendarPanel.remove"), danger: true, said: t("calendarPanel.removed"),
    run: async () => {
      await get(school.DELETE("/api/v1/calendar/{id}", { params: { path: { id: e.id } } }));
      await reload();
    },
  });
  const askDaysOff = () => openAsk({
    title: t("calendarPanel.daysOffAsk"), text: t("calendarPanel.daysOffText", { year: year.name }),
    fields: (
      <div className="grid gap-4 sm:grid-cols-2">
        {d.days_off.map((often, i) => (
          <SelectField key={i} label={weekday(i)} name="often" defaultValue={often}>
            {OFTEN.map((x) => <NativeSelectOption key={x} value={x}>{t(`calendarPanel.often.${x}`)}</NativeSelectOption>)}
          </SelectField>
        ))}
      </div>
    ),
    run: async (f) => {
      await get(school.PUT("/api/v1/calendar/days-off", { body: { year: year.id, days_off: f.getAll("often") as Often[] } }));
      await reload();
    },
  });

  const forWhom = (e: Entry) => e.classes.map((c) => c.name).join(", ") || t("calendarPanel.wholeSchool");
  const columns: Columns<Entry> = [
    {
      id: "when", header: t("calendarPanel.dates"),
      cell: ({ row: { original: { from_date: from, to_date: to } } }) => (
        <div className="tabular-nums">
          <b>{dayText(from)}{to !== from && ` - ${dayText(to)}`}</b>
          <p className="text-sm text-muted-foreground">{weekdayText(from)}{to !== from && ` - ${weekdayText(to)}`}</p>
        </div>
      ),
    },
    { id: "name", header: t("calendarPanel.name"), cell: ({ row }) => <b className="block min-w-40 break-words whitespace-normal">{localTitle(row.original)}</b> },
    { id: "kind", header: t("audit.field.kind"), cell: ({ row }) => <KindBadge kind={row.original.kind} /> },
    { id: "for", header: t("calendarPanel.forWhom"), cell: ({ row: { original: e } }) => <p className="min-w-32 whitespace-normal">{e.classes.length > 0 && `${t("calendarPanel.classes")}: `}{forWhom(e)}</p> },
    ...(changes ? [{
      id: "change", header: "",
      cell: ({ row: { original: e } }: { row: { original: Entry } }) => (
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="icon" className="size-11" aria-label={`${t("app.change")}: ${localTitle(e)}`} onClick={() => askEntry(e)}><Pencil aria-hidden /></Button>
          <Button variant="outline" size="icon" className="size-11" aria-label={`${t("calendarPanel.remove")}: ${localTitle(e)}`} onClick={() => askRemove(e)}><Trash2 aria-hidden /></Button>
        </div>
      ),
    }] : []),
  ];
  const coming = d.entries.filter((e) => e.to_date >= d.today);
  const earlier = d.entries.filter((e) => e.to_date < d.today).reverse();
  const daysOff = d.days_off.flatMap((often, i) => (often === "NEVER" ? [] : [{ day: weekday(i), often }]));

  return (
    <>
      {over && <p className="rounded-xl bg-black p-5 text-white">{t("calendarPanel.over")}</p>}
      {notice && (
        <div ref={said} tabIndex={-1} className="scroll-mt-20 outline-none">
          <NoticeBox
            title={t("calendarPanel.saved")} lines={[]} onClose={() => setNotice(null)}
            text={[notice.told && t("calendarPanel.told", { n: number(notice.told) }), notice.marked && t("calendarPanel.marked", { n: number(notice.marked) })].filter(Boolean).join(" ")}
          >
            {notice.marked > 0 && uses(me, "ATTENDANCE") && may(me, "SEE_ATTENDANCE") && (
              <Link to={`/admin/attendance?on=${notice.marked_from}`} className={buttonVariants({ className: "h-11" })}>{t("calendarPanel.toAttendance")}</Link>
            )}
          </NoticeBox>
        </div>
      )}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
        <div className="min-w-0">
          <h2 className="font-semibold">{t("calendarPanel.daysOff")}</h2>
          {daysOff.length ? <ul className="flex flex-wrap gap-x-5">{daysOff.map((x) => <li key={x.day}>{x.day}: <b>{t(`calendarPanel.often.${x.often}`)}</b></li>)}</ul> : <p>{t("calendarPanel.noDaysOff")}</p>}
        </div>
        {changes && <Button variant="outline" className="h-11" onClick={askDaysOff}><Pencil aria-hidden /> {t("calendarPanel.changeDaysOff")}</Button>}
      </section>
      <Days d={d} picked={picked} onPick={(on) => setPicked(inYear(on))} forWhom={forWhom} onAdd={changes ? () => askEntry(undefined, picked) : undefined} />
      <section className="grid min-w-0 gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 ref={heading} tabIndex={-1} className="text-xl font-bold outline-none">{t(over ? "calendarPanel.earlier" : "calendarPanel.coming")}</h2>
          {changes && <Button className="h-11" onClick={() => askEntry()}><Plus aria-hidden /> {t("calendarPanel.add")}</Button>}
        </div>
        {coming.length ? <DataTable columns={columns} rows={coming} id={(e) => e.id} />
          : !d.entries.length ? <div className="rounded-xl border"><Empty title={t("calendarPanel.none")} text={over ? undefined : t("calendarPanel.noneText")} /></div>
          : !over && <p className="text-muted-foreground">{t("calendarPanel.noneComing")}</p>}
        {earlier.length > 0 && (
          <>
            {!over && <h2 className="mt-2 text-xl font-bold">{t("calendarPanel.earlier")}</h2>}
            <DataTable columns={columns} rows={earlier} id={(e) => e.id} />
          </>
        )}
      </section>
      <AskDialog
        ask={ask} onClose={() => setAsk(null)}
        // The button of an entry goes with it
        finalFocus={() => said.current ?? (opener.current?.isConnected ? (opener.current as HTMLElement) : heading.current)}
      />
    </>
  );
}

function KindBadge({ kind }: { kind: Entry["kind"] }) {
  const { t } = useTranslation();
  return (
    <Badge variant="outline" className={cn("h-7 px-3 text-sm", kind === "HOLIDAY" && "border-black bg-black text-white")}>
      {kind === "SCHOOL_DAY" && <Check className="stroke-[4]" aria-hidden />}
      {kind === "EVENT" && <Star className="fill-current text-primary" aria-hidden />}
      {t(`calendarPanel.kind.${kind}`)}
    </Badge>
  );
}

// ── The months ──────────────────────────────────────────────────────────────

/** The whole year where there is room, else the month of the picked day. What is on that day stands in a bar, which there stays in sight. */
function Days({ d, picked, onPick, forWhom, onAdd }: { d: Calendar; picked: string; onPick: (on: string) => void; forWhom: (e: Entry) => string; onAdd?: () => void }) {
  const { t } = useTranslation();
  const look = dayOf(d);
  const { starts_on, ends_on } = d.year;
  const last = ends_on.slice(0, 7);
  const months = [starts_on.slice(0, 7)];
  while (months.at(-1)! < last) months.push(addMonths(months.at(-1)!, 1));
  const month = picked.slice(0, 7);
  const open = look(picked);

  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) document.getElementById(cellId(picked))?.focus();
    moved.current = false;
  }, [picked]);
  const key = (e: KeyboardEvent) => {
    const step = ARROWS[e.key];
    if (!step || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    const next = addDays(picked, step);
    if (next < starts_on || next > ends_on) return;
    moved.current = true;
    onPick(next);
  };
  const state = (x: Look) => t(`calendarPanel.${x.holiday || x.dayOff ? "noSchool" : x.partly ? "partly" : "school"}`);
  const words = (on: string) => {
    const x = look(on);
    const all = [dayName(on), on === d.today && t("attendancePanel.today"), state(x), ...x.entries.map((e) => `${t(`calendarPanel.kind.${e.kind}`)}: ${localTitle(e)}`)];
    return all.filter(Boolean).join(", ");
  };
  const signs: [string, Look, boolean?][] = [
    [t("calendarPanel.kind.HOLIDAY"), { holiday: true }], [t("calendar.DAY_OFF"), { dayOff: true }], [t("calendarPanel.partly"), { partly: true }],
    [t("calendarPanel.kind.SCHOOL_DAY"), { opened: true }], [t("calendarPanel.kind.EVENT"), { event: true }], [t("attendancePanel.today"), {}, true],
  ];
  const step = (by: number) => onPick(`${addMonths(month, by)}-01`);

  return (
    // Not a grid: there the bar could not leave its own row, and would not stay in sight
    <section aria-label={t("nav.calendar")} className="flex min-w-0 flex-col gap-4">
      <ul aria-label={t("calendarPanel.signs")} className="flex flex-wrap gap-x-5 gap-y-1">
        {signs.map(([name, x, today]) => <li key={name} className="flex items-center gap-2"><span className="w-10"><Cell look={x} n="8" today={today} /></span> {name}</li>)}
      </ul>
      <p className="hidden text-sm text-muted-foreground lg:block">{t("calendarPanel.keys")}</p>
      <div className="flex items-center justify-between gap-3 lg:hidden">
        <Button variant="outline" size="icon" className="size-11" aria-label={t("attendance.monthBefore")} disabled={month === months[0]} onClick={() => step(-1)}><ChevronLeft aria-hidden /></Button>
        <p role="status" className="text-center text-xl font-bold">{monthText(month)}</p>
        <Button variant="outline" size="icon" className="size-11" aria-label={t("attendance.monthAfter")} disabled={month === last} onClick={() => step(1)}><ChevronRight aria-hidden /></Button>
      </div>
      <div className="grid gap-x-8 gap-y-6 lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4" onKeyDown={key}>
        {months.map((m) => (
          <table key={m} className={cn("w-full table-fixed self-start", m !== month && "max-lg:hidden")}>
            <caption className="pb-2 text-left text-lg font-bold max-lg:sr-only">{monthText(m)}</caption>
            <thead>
              <tr>{weekdays().map((x, i) => <th key={x.bit} scope="col" abbr={weekday(i)} className="pb-1 text-xs font-semibold text-muted-foreground">{x.name}</th>)}</tr>
            </thead>
            <tbody>
              {monthGrid(m).map((week, w) => (
                <tr key={w}>
                  {week.map((on, i) => (
                    <td key={i} className="p-0.5">
                      {on && on >= starts_on && on <= ends_on && (
                        <button
                          type="button" id={cellId(on)} aria-label={words(on)} title={look(on).entries.map(localTitle).join(", ") || undefined}
                          aria-pressed={on === picked} aria-current={on === d.today ? "date" : undefined} tabIndex={on === picked ? 0 : -1} onClick={() => onPick(on)}
                          className="block w-full scroll-mt-24 scroll-mb-48 rounded-lg hover:ring-2 hover:ring-input aria-pressed:ring-2 aria-pressed:ring-black aria-pressed:ring-offset-2"
                        >
                          <Cell look={look(on)} n={String(Number(on.slice(8)))} today={on === d.today} />
                        </button>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      </div>
      <div className="z-10 flex max-h-[45dvh] flex-wrap items-center justify-between gap-3 overflow-y-auto rounded-xl bg-black p-3 pl-5 text-white lg:sticky lg:bottom-3">
        <div className="min-w-0 flex-1 basis-60 break-words">
          <p className="font-bold tabular-nums">{dayName(picked)}: {open.dayOff ? t("calendar.DAY_OFF") : state(open)}</p>
          {open.entries.length ? (
            <ul>{open.entries.map((e) => <li key={e.id}>{t(`calendarPanel.kind.${e.kind}`)}: <b>{localTitle(e)}</b> ({e.classes.length > 0 && `${t("calendarPanel.classes")}: `}{forWhom(e)})</li>)}</ul>
          ) : <p>{t("calendarPanel.nothing")}</p>}
        </div>
        {onAdd && <Button className="h-11" onClick={onAdd}><Plus aria-hidden /> {t("calendarPanel.addHere")}</Button>}
      </div>
    </section>
  );
}

// ── The form for an entry ───────────────────────────────────────────────────

/** `e`: the one that is changed. `on`: the day a new one begins with. Read from the form by `run`. */
function EntryFields({ d, e, on = "" }: { d: Calendar; e?: Entry; on?: string }) {
  const { t } = useTranslation();
  const me = useMe();
  const [from, setFrom] = useState(e?.from_date ?? on);
  const [to, setTo] = useState(e?.to_date ?? on);
  const [some, setSome] = useState(!!e?.classes.length);
  const [chosen, setChosen] = useState(e?.classes.map((c) => c.id) ?? []);
  const sees = may(me, "SEE_STUDENTS") || may(me, "SEE_SCHOOL");
  const q = useQuery({ queryKey: ["admin", "classes"], queryFn: () => get(school.GET("/api/v1/classes")), enabled: sees });
  // Somebody who sees only the own classes must not lose the others by saving
  const all = [...(q.data ?? []), ...(e?.classes ?? []).filter((c) => !q.data?.some((x) => x.id === c.id))];
  const days = { type: "date", required: true, max: d.year.ends_on };
  // Before the children are moved up nobody is in a class of the next year yet
  const nobody = some && d.years.some((y) => y.is_current && y.ends_on < d.year.starts_on);
  return (
    <>
      <fieldset className="grid gap-2">
        <legend className="mb-1.5 text-[15px] font-semibold">{t("calendarPanel.what")}</legend>
        {KINDS.map((k) => (
          <Choice key={k} name="kind" value={k} defaultChecked={k === (e?.kind ?? "HOLIDAY")}>
            <b className="block">{t(`calendarPanel.kind.${k}`)}</b> <span className="text-sm text-muted-foreground">{t(`calendarPanel.kindText.${k}`)}</span>
          </Choice>
        ))}
      </fieldset>
      <Field label={t("calendarPanel.name")} name="title" defaultValue={e?.title} maxLength={NAME_MAX} autoComplete="off" required />
      <Field label={t("calendarPanel.nameHi")} help={t("calendarPanel.nameHiHelp")} name="title_hi" defaultValue={e?.title_hi ?? ""} maxLength={NAME_MAX} autoComplete="off" lang="hi" />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label={t("calendarPanel.from")} name="from" min={d.year.starts_on} value={from} {...days}
          // Most entries are for one day: the last day goes along until it is another one
          onChange={(x) => { const next = x.target.value; if (to === from || to < next) setTo(next); setFrom(next); }}
        />
        <Field label={t("calendarPanel.to")} name="to" min={from || d.year.starts_on} value={to} {...days} onChange={(x) => setTo(x.target.value)} />
      </div>
      {!sees && !e?.classes.length ? <p>{t("calendarPanel.whole")}</p> : (
        <div className="grid gap-2">
          <label className="flex min-h-11 cursor-pointer items-center gap-3 font-semibold">
            <input
              type="checkbox" className="size-5 shrink-0 accent-primary" checked={some} onChange={(x) => setSome(x.target.checked)}
              // Without a class it would be for the whole school
              ref={(box) => box?.setCustomValidity(some && !chosen.length ? t("calendarPanel.chooseClass") : "")}
            />
            {t("calendarPanel.some")}
          </label>
          {some && (
            <fieldset className="flex flex-wrap gap-2">
              <legend className="sr-only">{t("calendarPanel.classes")}</legend>
              {all.map((c) => (
                <label key={c.id} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-input px-3 font-medium has-checked:border-black has-checked:ring-1 has-checked:ring-black">
                  <input
                    type="checkbox" name="class" value={c.id} className="size-5 accent-primary" checked={chosen.includes(c.id)}
                    onChange={(x) => setChosen(x.target.checked ? [...chosen, c.id] : chosen.filter((id) => id !== c.id))}
                  />
                  {c.name}
                </label>
              ))}
              {sees && <Load q={q}>{() => null}</Load>}
            </fieldset>
          )}
        </div>
      )}
      {may(me, "SEND_NOTIFICATIONS") && uses(me, "NOTICES") && to >= d.today && (
        <div className="grid gap-1.5 rounded-lg border border-input p-3">
          <label className="flex min-h-11 cursor-pointer items-center gap-3 font-semibold">
            <input type="checkbox" name="tell" className="size-5 shrink-0 accent-primary" aria-describedby="tell-help" disabled={nobody} /> {t("calendarPanel.tell")}
          </label>
          <div id="tell-help"><Note>{t(`calendarPanel.${nobody ? "tellNobody" : some ? "tellSome" : "tellWhole"}`)}</Note></div>
        </div>
      )}
    </>
  );
}
