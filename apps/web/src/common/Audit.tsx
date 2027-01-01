import { monthText, weekdayName } from "@vidya/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { number, when } from "@/i18n";
import { DataTable, Heading, type Columns } from "./DataTable";
import { day } from "./modules";
import { Empty, Problem, Spinner } from "./states";

type Row = {
  id: number; who?: string | null; who_login?: string | null; action: string; ip?: string | null; created_at: string;
  target_name?: string | null;
  target_login?: string | null;
  before_data?: unknown; after_data?: unknown; reason?: string | null;
};
type Thing = Record<string, unknown>;

const isThing = (v: unknown): v is Thing => !!v && typeof v === "object" && !Array.isArray(v);
const isPerson = (v: unknown): v is Thing => isThing(v) && "name" in v && ("login_id" in v || "student_id" in v);
/** One of a timetable */
const isLesson = (v: unknown): v is Thing & { weekday: number } => isThing(v) && typeof v.weekday === "number" && "period" in v;
/** Where one line would be too much: a family, or two logins */
const isDeep = (data: unknown): data is Thing => isThing(data) && Object.values(data).some((v) => (isThing(v) && Object.keys(v).length > 0) || (Array.isArray(v) && v.some(isThing)));

function useWords() {
  const { t, i18n } = useTranslation();
  const label = (k: string) => (i18n.exists(`audit.field.${k}`) ? t(`audit.field.${k}`) : k.replaceAll("_", " "));
  /** What the calendar says with codes, in words */
  const codes = (k: "kind" | "days_off", x: unknown) => [x].flat().map((code) => t(`calendarPanel.${k === "kind" ? k : "often"}.${String(code)}`));
  /** Parts of the app by name. An old entry can hold a name that no longer exists: it stays as it is */
  const modules = (x: unknown) => [x].flat().map((code) => (i18n.exists(`modules.${String(code)}.name`) ? t(`modules.${String(code)}.name`) : code));
  /** What became of a leave. An old word without a text stays as it is */
  const status = (x: unknown) => (i18n.exists(`leave.status.${String(x)}`) ? t(`leave.status.${String(x)}`) : x);
  /** What payroll says with codes. `fields` names what changed: some names are only there */
  const pay: Record<string, (code: string) => string> = {
    pay_line: (x) => `pay.kind.${x}`, paid_how: (x) => `pay.how.${x}`, rule: (x) => `pay.rule.${x}`, fields: (x) => `audit.field.${x}`,
  };
  const payWords = (k: string, x: unknown) => [x].flat().map((code) => {
    const key = pay[k]!(String(code));
    return i18n.exists(key) ? t(key) : String(code).replaceAll("_", " ");
  });
  /** 2026-12 as December 2026 */
  const month = (x: unknown) => (typeof x === "string" && /^\d{4}-\d\d$/.test(x) ? monthText(x) : x);
  /** Sunita Devi (P1001, Mother, First contact, sees Asha Kumar (1001)) */
  const person = (v: Thing): string => {
    const children = Array.isArray(v.children) ? v.children : [];
    const more = [
      v.login_id ?? v.student_id,
      typeof v.relation === "string" && t(`relation.${v.relation}`),
      v.first_contact === true && t("parents.first"),
      children.length > 0 && t("parents.seesShort", { children: value(children) }),
    ];
    return `${String(v.name)} (${more.filter(Boolean).join(", ")})`;
  };
  /** Monday, Period 3: Maths, Ramesh Kumar, Room: 12 */
  const lesson = ({ weekday, period, subject, teacher, room }: Thing & { weekday: number }) =>
    `${weekdayName(weekday)}, ${String(period)}: ${[subject, teacher, room && t("timetablePanel.inRoom", { room })].filter(Boolean).join(", ")}`;
  const value = (v: unknown): string =>
    v == null ? "-"
      : typeof v === "boolean" ? t(v ? "app.yes" : "app.no")
      : Array.isArray(v) ? v.map(value).join(v.some(isThing) ? "; " : ", ") || "-"
      : isPerson(v) ? person(v)
      : isLesson(v) ? lesson(v)
      : !isThing(v) ? String(v).replace(/^\d{4}-\d\d-\d\d$/, day)
      : typeof v.from === "string" && typeof v.to === "string" ? `${v.from} → ${v.to}`
      : lines(v).join("; ") || "-";
  /** One for each field. What stands in the name of a person already is not said twice. */
  const lines = (v: Thing): string[] => {
    const { name, student_id, login_id, ...rest } = v;
    const who = isPerson(v) && isDeep(v);
    return [
      ...(who ? [person({ name, student_id, login_id })] : []),
      ...Object.entries(who ? rest : v).map(([k, x]) => `${label(k)}: ${value(k === "kind" || k === "days_off" ? codes(k, x) : k === "module" || k === "modules" ? modules(x) : k === "status" ? status(x) : k in pay ? payWords(k, x) : month(x))}`),
    ];
  };
  return { lines };
}

/** Of students, and of the staff */
const REGISTERS = ["attendance_", "staff_attendance_"];
/** With the numbers of a whole section or of all staff, or with those whose mark became another one */
const isRegister = (v: unknown): v is Thing & { date: string } => isThing(v) && typeof v.date === "string";
/** `student_id` or `staff_id` */
const idOf = (x: Thing) => String(x.student_id ?? x.staff_id);
const marksOf = (r: Thing) => (Array.isArray(r.marks) ? r.marks.filter(isThing) : []);
const COUNTS = { absent: "ABSENT", late: "LATE", half_day: "HALF_DAY", leave: "LEAVE", present: "PRESENT" };

const MINUTE_MS = 60_000;

/** Attendance of a section, or of the staff, on a day. A correction stands in one line for each person: Asha Kumari (1001): Present → Absent */
function Marks({ before, after, at }: { before: unknown; after: unknown; at: string }) {
  const { t } = useTranslation();
  const both = [before, after].filter(isRegister);
  const last = both.at(-1)!;
  // Saved on a later day. From a browser or a phone with internet it is there within seconds
  const marked = typeof last.marked_at === "string" && Date.parse(at) - Date.parse(last.marked_at) > MINUTE_MS && last.marked_at;
  /** The present one, or both when they differ */
  const change = (all: string[]) => [...new Set(all)].join(" → ");
  const word = (mark: unknown) => t(`attendance.mark.${typeof mark === "string" ? mark : "NONE"}`);
  const count = (r: Thing, k: string) => (typeof r[k] === "number" ? r[k] : 0);
  const people = new Map(both.flatMap(marksOf).map((x) => [idOf(x), x]));
  const rows = [...people].map(([id, x]) => ({
    who: `${String(x.name)} (${id})`,
    marks: change(both.map((r) => word(marksOf(r).find((y) => idOf(y) === id)?.mark))),
  }));
  // Those who are simply present are most of a class: only when somebody wants to see them
  const present = rows.filter((x) => x.marks === word("PRESENT"));
  const line = (x: (typeof rows)[number]) => <li key={x.who}>{x.who}: {x.marks}</li>;
  return (
    <div className="grid gap-1 tabular-nums">
      <b>{"class" in last ? `${t("people.class")} ${String(last.class)}-${String(last.name)}` : t("nav.staff")}, {day(last.date)}</b>
      {marked && <p>{t("audit.markedAt", { at: when(marked) })}</p>}
      <p className="empty:hidden">{Object.entries(COUNTS).filter(([k]) => both.some((r) => count(r, k))).map(([k, mark]) => `${word(mark)}: ${change(both.map((r) => number(count(r, k))))}`).join(", ")}</p>
      <ul>{rows.filter((x) => !present.includes(x)).map(line)}</ul>
      {present.length > 0 && (
        <details>
          <summary className="cursor-pointer py-1 font-medium">{word("PRESENT")}: {number(present.length)}</summary>
          <ul>{present.map(line)}</ul>
        </details>
      )}
    </div>
  );
}

/** Flat data in one line, a family or two logins line by line before and after. */
function Details({ row: r }: { row: Row }) {
  const { t } = useTranslation();
  const { lines } = useWords();
  const before = isThing(r.before_data) ? lines(r.before_data) : [];
  const after = isThing(r.after_data) ? lines(r.after_data) : [];
  const part = (title: string, all: string[]) => all.length > 0 && (
    <div>{before.length > 0 && after.length > 0 && <b>{title}</b>}{all.map((x) => <p key={x}>{x}</p>)}</div>
  );
  return (
    <div className="min-w-60 break-words whitespace-normal">
      {REGISTERS.some((x) => r.action.startsWith(x)) && (isRegister(r.before_data) || isRegister(r.after_data)) ? <Marks before={r.before_data} after={r.after_data} at={r.created_at} />
        : isDeep(r.before_data) || isDeep(r.after_data)
        ? <div className="grid gap-2">{part(t("audit.before"), before)}{part(t("audit.after"), after)}</div>
        : <>{before.length > 0 && `${before.join("; ")} → `}{after.join("; ")}</>}
      {r.reason && <p className="mt-2 font-semibold">{t("audit.reason", { reason: r.reason })}</p>}
    </div>
  );
}

export function Audit({ area, load }: { area: string; load: (before?: number) => Promise<Row[]> }) {
  const { t, i18n } = useTranslation();
  const q = useInfiniteQuery({
    queryKey: [area, "audit"],
    queryFn: ({ pageParam }) => load(pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => (last.length === 50 ? last.at(-1)!.id : undefined),
  });
  const rows = q.data?.pages.flat() ?? [];
  const columns: Columns<Row> = [
    { id: "when", header: t("audit.when"), cell: ({ row }) => <span className="tabular-nums">{when(row.original.created_at)}</span> },
    ...(area === "admin"
      ? [{ id: "who", header: t("audit.who"), cell: ({ row }: { row: { original: Row } }) => (() => {
          const { who, who_login, target_name, target_login } = row.original;
          if (!who) return t("audit.system");
          const opener = `${who} (${who_login})`;
          if (!target_name) return opener;
          const target = target_login ? `${target_name} (${target_login})` : target_name;
          return t("openAs.auditWho", { opener, target });
        })() }]
      : []),
    {
      id: "what",
      header: t("audit.what"),
      cell: ({ row }) => {
        const key = `audit.action.${row.original.action}`;
        return <b>{i18n.exists(key) ? t(key) : row.original.action}</b>;
      },
    },
    {
      id: "details",
      header: t("audit.details"),
      cell: ({ row }) => <Details row={row.original} />,
    },
    { id: "ip", header: t("audit.ip"), cell: ({ row }) => <span className="tabular-nums">{row.original.ip}</span> },
  ];
  return (
    <>
      <Heading title={t("nav.audit")} />
      {q.isPending ? <Spinner /> : q.isError && !rows.length ? <Problem error={q.error} retry={() => void q.refetch()} /> : rows.length ? (
        <DataTable columns={columns} rows={rows} id={(r) => r.id} />
      ) : (
        <div className="rounded-xl border"><Empty title={t("audit.none")} /></div>
      )}
      {q.hasNextPage && (
        <Button variant="outline" size="lg" className="mx-auto" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
          {q.isFetchingNextPage ? t("app.loading") : t("app.older")}
        </Button>
      )}
    </>
  );
}
