import { Failure, number, timeText } from "@vidya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, Pencil, Plus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router";
import { toast } from "sonner";
import { get, school, type Schema } from "@/api";
import { AskLeave, leave } from "@/common/AskLeave";
import { Heading } from "@/common/DataTable";
import { Field } from "@/common/fields";
import { Empty, FormError, Load } from "@/common/states";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { may, orNothing, useMe, useReload, uses } from "./session";
import { SectionWeek, TeacherWeek } from "./TimetableWeek";

type Overview = Schema["TimetableOverview"];
type Period = Schema["Period"];

const PERIODS_MAX = 20;
const NAME_MAX = 30;

export function TimetablePage() {
  const { t } = useTranslation();
  const me = useMe();
  const off = !uses(me, "TIMETABLE");
  const changes = !off && may(me, "CHANGE_TIMETABLE");
  const [params] = useSearchParams();
  const section = Number(params.get("section"));
  const teacher = Number(params.get("teacher"));
  return (
    <>
      <Heading title={t("nav.timetable")} />
      {off && <p className="rounded-xl bg-black p-5 text-white">{t("moduleOff.look")}</p>}
      {section ? <SectionWeek key={section} id={section} changes={changes} />
        : teacher ? <TeacherWeek key={teacher} id={teacher} />
        : <Start off={off} changes={changes} times={changes && params.get("part") === "times"} />}
    </>
  );
}

const overviewKey = (off: boolean) => ["admin", "timetable", "all", off];

/** The times of the periods come first: without them nothing can be put anywhere. */
function Start({ off, changes, times }: { off: boolean; changes: boolean; times: boolean }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: overviewKey(off), queryFn: () => get(school.GET("/api/v1/timetable")).catch(orNothing<Overview | null>(off, null)) });
  return (
    <Load q={q}>
      {(d) => times || (changes && !d?.periods.length) ? <Times periods={d?.periods ?? []} version={d?.periods_version ?? ""} />
        : d?.periods.length ? <All d={d} changes={changes} />
        : <div className="rounded-xl border"><Empty title={t("timetablePanel.nothing")} text={off ? undefined : t("timetablePanel.nothingText")} /></div>}
    </Load>
  );
}

// ── Every section and every teacher ─────────────────────────────────────────

function All({ d, changes }: { d: Overview; changes: boolean }) {
  const { t } = useTranslation();
  const lessons = (n: number) => (n ? t("timetablePanel.lessons", { n: number(n) }) : t("timetablePanel.noLessons"));
  return (
    <>
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
        <div className="min-w-0">
          <h2 className="font-semibold">{t("timetablePanel.times")}</h2>
          <p className="tabular-nums">
            {t("timetablePanel.timesLine", { n: number(d.periods.filter((p) => !p.is_break).length), from: timeText(d.periods[0]!.starts_at), to: timeText(d.periods.at(-1)!.ends_at) })}
          </p>
        </div>
        {changes && <Link to="?part=times" className={cn(buttonVariants({ variant: "outline" }), "h-11")}><Pencil aria-hidden /> {t("timetablePanel.changeTimes")}</Link>}
      </section>
      <section className="grid gap-3">
        <h2 className="text-xl font-bold">{t("setup.sections")}</h2>
        {d.sections.length ? (
          <Tiles of={d.sections.map((s) => ({
            to: `?section=${s.section_id}`, name: `${s.class_name}-${s.section_name}`, before: t("people.class"), line: lessons(s.lessons),
            missing: s.without_teacher > 0 && t("timetablePanel.without", { n: number(s.without_teacher) }),
          }))} />
        ) : <div className="rounded-xl border"><Empty title={t("setup.noClasses")} text={t("people.noClass")} /></div>}
      </section>
      <section className="grid gap-3">
        <h2 className="text-xl font-bold">{t("timetablePanel.teachers")}</h2>
        {d.teachers.length ? <Tiles of={d.teachers.map((x) => ({ to: `?teacher=${x.user_id}`, name: x.name, line: lessons(x.lessons) }))} />
          : <p className="text-muted-foreground">{t("setup.noTeachers")}</p>}
      </section>
    </>
  );
}

function Tiles({ of }: { of: { to: string; name: string; before?: string; line: string; missing?: string | false }[] }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {of.map((x) => (
        <li key={x.to}>
          <Link to={x.to} state="opened" className="flex h-full min-h-14 items-center justify-between gap-2 rounded-xl border p-4 transition-colors hover:border-primary">
            <span className="min-w-0 break-words">
              <b className="block text-lg leading-tight">{x.before && <span className="sr-only">{x.before} </span>}{x.name}</b>
              <span className="block text-sm text-muted-foreground tabular-nums">{x.line}</span>
              {x.missing && <span className="block text-sm font-semibold text-primary tabular-nums">{x.missing}</span>}
            </span>
            <ChevronRight className="size-5 shrink-0 text-primary" aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  );
}

// ── The times of the periods ────────────────────────────────────────────────

/** `key`: the ID, or below 0 for a new one */
type Row = { key: number; name: string; from: string; to: string; is_break: boolean };

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const DAY_END = minutes("23:59");
const time = (n: number) => [Math.floor(n / 60), n % 60].map((x) => String(x).padStart(2, "0")).join(":");
/** Half typed ones are empty, and not wrong yet */
const isWrong = (r: Row, all: Row[]) => !!r.from && !!r.to && (r.to <= r.from || all.some((o) => o !== r && o.from && o.from < r.to && r.from < o.to));

/** What most schools do, to begin with: assembly, eight periods of 40 minutes, a break after the fourth. */
function usualDay(name: (key: string, n?: string) => string): Row[] {
  const day = [{ name: name("assembly"), long: 15, is_break: true }, ...Array.from({ length: 8 }, (_, i) => ({ name: name("period", number(i + 1)), long: 40, is_break: false }))];
  day.splice(5, 0, { name: name("lunch"), long: 20, is_break: true });
  let at = minutes("08:00");
  return day.map(({ long, ...r }, i) => ({ ...r, key: -1 - i, from: time(at), to: time(at += long) }));
}

function Times({ periods, version }: { periods: Period[]; version: string }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const reload = useReload();
  const [draft, setDraft] = useState<Row[] | null>(null);
  // Of the times that the draft began with. Loading newer ones does not mean that anybody looked at them
  const [base, setBase] = useState(version);
  const [by, setBy] = useState("30");
  const add = useRef<HTMLButtonElement>(null);
  const first = !periods.length;
  const name = (key: string, n?: string) => t(`timetablePanel.${key}`, { n });
  const rows = draft ?? (first ? usualDay(name) : periods.map((p) => ({ key: p.id, name: p.name, from: p.starts_at, to: p.ends_at, is_break: p.is_break })));
  const m = useMutation({
    mutationFn: () => get(school.PUT("/api/v1/timetable/periods", {
      body: {
        version: draft ? base : version,
        // One that somebody else removed in the meantime becomes a new one
        periods: rows.map((r) => ({ id: periods.some((p) => p.id === r.key) ? r.key : null, name: r.name, starts_at: r.from, ends_at: r.to, is_break: r.is_break })),
      },
    })),
    onError: async (e) => {
      if (!(e instanceof Failure) || e.code !== "timetable_changed") return;
      await reload();
      const now = client.getQueryData<Overview | null>(overviewKey(false));
      if (now) setBase(now.periods_version);
    },
    onSuccess: (saved) => {
      toast.success(t("app.saved"));
      // At once: a new period without its ID would be added a second time
      client.setQueryData<Overview | null>(overviewKey(false), (old) => old && { ...old, ...saved });
      setDraft(null);
      void reload();
    },
  });
  // What changes while it is being saved would be lost with the draft
  const change = (next: Row[] | null) => {
    if (m.isPending) return;
    m.reset();
    if (!draft) setBase(version);
    setDraft(next);
  };
  const set = (r: Row, x: Partial<Row>) => change(rows.map((o) => (o === r ? { ...r, ...x } : o)));
  const addRow = () => {
    const from = rows.at(-1)?.to || "08:00";
    change([...rows, {
      key: Math.min(0, ...rows.map((r) => r.key)) - 1, name: name("period", number(rows.filter((r) => !r.is_break).length + 1)),
      from, to: time(Math.min(minutes(from) + 40, DAY_END)), is_break: false,
    }]);
  };
  const moved = (n: number) => {
    const next = (x: string) => (x ? minutes(x) + n : 0);
    if (!n || rows.some((r) => [r.from, r.to].some((x) => next(x) < 0 || next(x) > DAY_END))) return null;
    return rows.map((r) => ({ ...r, from: r.from && time(next(r.from)), to: r.to && time(next(r.to)) }));
  };
  const step = Math.floor(Math.abs(Number(by))) || 0;
  const [earlier, later] = [moved(-step), moved(step)];

  return (
    <form className="grid min-w-0 gap-4" onSubmit={(e) => { e.preventDefault(); if (!m.isPending) m.mutate(); }}>
      {first ? <p className="rounded-xl bg-black p-5 text-white">{t("timetablePanel.first")}</p>
        : <Link to="/admin/timetable" className={cn(buttonVariants({ variant: "outline" }), "h-11 justify-self-start")}><ArrowLeft aria-hidden /> {t("timetablePanel.all")}</Link>}
      <div>
        <h2 className="text-xl font-bold">{t("timetablePanel.times")}</h2>
        <p className="text-muted-foreground">{t("timetablePanel.timesText")}</p>
      </div>
      <fieldset className="flex flex-wrap items-end gap-3 rounded-xl border p-4">
        <legend className="sr-only">{t("timetablePanel.move")}</legend>
        <p className="w-full font-semibold">{t("timetablePanel.move")}</p>
        <div className="w-28"><Field label={t("timetablePanel.minutes")} type="number" min={1} max={720} value={by} onChange={(e) => setBy(e.target.value)} /></div>
        <Button type="button" variant="outline" className="h-11" disabled={!earlier} onClick={() => earlier && change(earlier)}>{t("timetablePanel.earlier")}</Button>
        <Button type="button" variant="outline" className="h-11" disabled={!later} onClick={() => later && change(later)}>{t("timetablePanel.later")}</Button>
      </fieldset>
      <div className="min-w-0 overflow-hidden rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow className="bg-secondary hover:bg-secondary">
              {[t("timetablePanel.name"), t("timetablePanel.from"), t("timetablePanel.to"), t("timetablePanel.long"), t("timetablePanel.break"), ""].map((x, i) => <TableHead key={i} className="font-semibold">{x}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => {
              const wrong = isWrong(r, rows);
              const at = { type: "time", className: "w-36", required: true, "aria-invalid": wrong || undefined };
              return (
                <TableRow key={r.key} className="hover:bg-transparent">
                  <TableCell className="w-full"><Input className="min-w-40" aria-label={t("timetablePanel.name")} value={r.name} maxLength={NAME_MAX} autoComplete="off" required onChange={(e) => set(r, { name: e.target.value })} /></TableCell>
                  <TableCell><Input {...at} aria-label={`${t("timetablePanel.from")}: ${r.name}`} value={r.from} onChange={(e) => set(r, { from: e.target.value })} /></TableCell>
                  <TableCell><Input {...at} aria-label={`${t("timetablePanel.to")}: ${r.name}`} value={r.to} onChange={(e) => set(r, { to: e.target.value })} /></TableCell>
                  <TableCell className="tabular-nums">{r.from && r.to && !wrong && t("timetablePanel.min", { n: number(minutes(r.to) - minutes(r.from)) })}</TableCell>
                  <TableCell>
                    <label className="grid size-11 cursor-pointer place-items-center">
                      <input type="checkbox" className="size-5 accent-primary" aria-label={`${t("timetablePanel.break")}: ${r.name}`} checked={r.is_break} onChange={(e) => set(r, { is_break: e.target.checked })} />
                    </label>
                  </TableCell>
                  <TableCell>
                    <Button
                      type="button" variant="outline" size="icon" className="size-11" aria-label={t("timetablePanel.remove", { name: r.name })}
                      onClick={() => { change(rows.filter((o) => o !== r)); add.current?.focus(); }}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <Button ref={add} type="button" variant="outline" className="h-11 justify-self-start" disabled={rows.length >= PERIODS_MAX} onClick={addRow}><Plus aria-hidden /> {t("timetablePanel.add")}</Button>
      <FormError error={m.error} />
      {draft && m.error instanceof Failure && m.error.code === "timetable_changed" && <p className="font-semibold">{t("timetablePanel.timesChanged")}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="h-11" aria-busy={m.isPending} disabled={!rows.length || (!draft && !first)}>{m.isPending ? t("app.loading") : t("timetablePanel.saveTimes")}</Button>
        {draft && <Button type="button" variant="outline" className="h-11" onClick={() => leave(() => change(null))}>{t("app.cancel")}</Button>}
      </div>
      <AskLeave unsaved={!!draft} />
    </form>
  );
}
