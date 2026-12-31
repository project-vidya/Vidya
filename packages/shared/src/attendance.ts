import i18n from "i18next";
import type { Schema } from "./client";

export type Mark = Schema["Mark"];
export type OneMark = { id: number; mark: Mark | null };
/** In the order in which they are offered */
export const allMarks = ["PRESENT", "ABSENT", "LATE", "HALF_DAY", "LEAVE"] as const satisfies readonly Mark[];

// ---- Days. A day is written as 2026-12-28, a month as 2026-12.

const DAY = 86_400_000;
/** India is always this much ahead of UTC */
const INDIA = 330 * 60_000;
const utc = (on: string) => Date.parse(`${on}T00:00:00Z`);

/** The day in India at this moment, in milliseconds */
export const indiaDay = (at: number) => new Date(at + INDIA).toISOString().slice(0, 10);
/** The time of day in India at this moment, such as 08:30 */
export const indiaTime = (at: number) => new Date(at + INDIA).toISOString().slice(11, 16);
/** How wrong the clock of a phone is: add it to the phone's time. `now` is the clock of the server, `phone` the phone's when the answer came. */
export const clockError = (now: string, phone: number) => Date.parse(now) - phone;
export const addDays = (on: string, days: number) => new Date(utc(on) + days * DAY).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((utc(to) - utc(from)) / DAY);
export function addMonths(month: string, months: number) {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + months, 1)).toISOString().slice(0, 7);
}
/** 28/12/2026 */
export const dayText = (on: string) => on.split("-").reverse().join("/");
const inWords = (on: string, how: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(i18n.language, { ...how, timeZone: "UTC" }).format(utc(on));
/** Monday, in the chosen language */
export const weekdayText = (on: string) => inWords(on, { weekday: "long" });
/** December 2026, in the chosen language */
export const monthText = (month: string) => inWords(`${month}-01`, { month: "long", year: "numeric" });

/** The days of a month in weeks, Monday first. `null` stands for a day of another month. */
export function monthGrid(month: string): (string | null)[][] {
  const first = `${month}-01`;
  const length = daysBetween(first, `${addMonths(month, 1)}-01`);
  // Sunday is 0
  const before = (new Date(utc(first)).getUTCDay() + 6) % 7;
  const weeks = Math.ceil((before + length) / 7);
  return Array.from({ length: weeks }, (_, w) => Array.from({ length: 7 }, (_, d) => {
    const n = w * 7 + d - before;
    return n >= 0 && n < length ? addDays(first, n) : null;
  }));
}

// ---- What a phone keeps of a section

export type RegisterRow = Schema["RegisterRow"];
export type Register = Schema["Register"];
export type DaySection = Schema["DaySection"];
export type AttendanceDay = Schema["AttendanceDay"];
/** Enough to mark the section without internet. `gone`: names of children who were on the list before, for a mark that was not taken. */
export type Kept = Pick<Register, "section_id" | "class_name" | "section_name" | "on" | "version" | "saved" | "may" | "closed" | "students"> & { gone: RegisterRow[] };

export function keep(r: Register, before?: Kept): Kept {
  const here = new Set(r.students.map((x) => x.id));
  const { section_id, class_name, section_name, on, version, saved, may, closed, students } = r;
  const gone = before ? [...before.students, ...before.gone].filter((x) => !here.has(x.id)) : [];
  return { section_id, class_name, section_name, on, version, saved, may, closed, students, gone: gone.slice(0, 20) };
}

/** The kept register for this day. On a new day it is the same children, with nothing marked, and school as far as this one knows. `null`: the phone has a later one. */
export function onDay(kept: Kept, on: string): Kept | null {
  if (kept.on === on) return kept;
  if (kept.on > on) return null;
  return { ...kept, on, version: null, saved: null, may: "SAVE", closed: null, students: kept.students.map((x) => ({ ...x, mark: null, on_leave: false })) };
}

/** An answer that was on its way while a save went through is older than what the phone knows. */
export const isOlder = (r: { version?: number | null }, known: { version?: number | null }) => (r.version ?? 0) < (known.version ?? 0);

/** Before the first save everybody stands on present, and who has approved leave on that. `saved`: somebody has marked it, or it waits on this phone. */
export const startMark = (row: RegisterRow, saved: boolean): Mark | null => row.mark ?? (saved ? null : row.on_leave ? "LEAVE" : "PRESENT");

/** The rows with the marks of a save on them. Children the save does not name keep what they have. */
export function withMarks(rows: RegisterRow[], marks: OneMark[]): RegisterRow[] {
  const mine = new Map(marks.map((x) => [x.id, x.mark]));
  return rows.map((x) => (mine.has(x.id) ? { ...x, mark: mine.get(x.id) } : x));
}

export function countMarks(rows: RegisterRow[]): Schema["Counts"] {
  const n = (mark: Mark) => rows.filter((x) => x.mark === mark).length;
  return { present: n("PRESENT"), absent: n("ABSENT"), late: n("LATE"), half_day: n("HALF_DAY"), leave: n("LEAVE") };
}

export type Difference = { row: RegisterRow; mine: Mark | null; there: Mark | null };
/** Whose mark differs, and how. Children who are not on the list any more are not in it. */
export function differences(mine: OneMark[], there: RegisterRow[]): Difference[] {
  const marks = new Map(mine.map((x) => [x.id, x.mark]));
  return there.flatMap((row) => {
    const [a, b] = [marks.get(row.id), row.mark ?? null];
    return a === undefined || a === b ? [] : [{ row, mine: a, there: b }];
  });
}

/** Whose parents get a message: who is absent now and was not on the server, and the other way round. */
export function messages(marks: OneMark[], there: RegisterRow[]) {
  const changed = differences(marks, there);
  return {
    absent: changed.filter((x) => x.mine === "ABSENT").map((x) => x.row),
    notAnyMore: changed.filter((x) => x.there === "ABSENT").map((x) => x.row),
  };
}

/** Whom a save does not call present. Those whose name is not in `rows` are counted for each mark. */
export function notPresent(marks: OneMark[], rows: RegisterRow[]) {
  const known = new Map(rows.map((x) => [x.id, x]));
  const others = marks.filter((x) => x.mark !== "PRESENT");
  const without = others.filter((x) => !known.has(x.id));
  return {
    named: others.flatMap(({ id, mark }) => (known.has(id) ? [{ row: known.get(id)!, mark }] : [])),
    counted: [...allMarks, null].map((mark) => ({ mark, n: without.filter((x) => x.mark === mark).length })).filter((x) => x.n > 0),
  };
}

// ---- What waits on a phone until the server has it

/**
 * One save of one section on one day, without names.
 * - `waiting`: never sent. A newer save takes its place.
 * - `tried`: sent at least once without an answer. Perhaps only the answer was lost, so it is never changed: the server knows its `client_id`.
 * - `refused`: the server said no, see `code`. Stays until the person has dealt with it.
 * - `left_out`: taken, but not as sent: not for the children in `left_out`, and on leave for those in `leave_instead`. Stays until the person has
 *   seen it.
 */
export type Entry = {
  client_id: string;
  section_id: number;
  /** Such as "5-A" */
  label: string;
  on: string;
  marked_at: string;
  based_on: number | null;
  marks: OneMark[];
  state: "waiting" | "tried" | "refused" | "left_out";
  code?: string;
  left_out?: number[];
  leave_instead?: number[];
};

/** After these the same save can still be taken later. All other codes are a no. */
const LATER = ["offline", "server_error", "unknown", "signed_out", "change_password_first"];
/** The server cannot be asked at all now, so the other entries need no try */
export const stopsSending = (code: string) => ["offline", "signed_out", "change_password_first"].includes(code);

type Place = Pick<Entry, "section_id" | "on">;
const same = (a: Place, b: Place) => a.section_id === b.section_id && a.on === b.on;
/** Not answered yet */
export const isOpen = (e: Entry) => e.state === "waiting" || e.state === "tried";
/** The newest save of this section and day that has no answer yet */
export const openEntry = (queue: Entry[], place: Place) => queue.findLast((e) => isOpen(e) && same(e, place));
export const refusedEntry = (queue: Entry[], place: Place) => queue.find((e) => e.state === "refused" && same(e, place));
/** What the school does not have. A note about children who were left out is not one of them. */
export const unsent = (queue: Entry[]) => queue.filter((e) => e.state !== "left_out");

/** A new save. For each section and day at most one that was tried stays before it. */
export const addEntry = (queue: Entry[], e: Entry): Entry[] =>
  [...queue.filter((x) => !same(x, e) || x.state === "tried" || x.state === "left_out"), e];

/** The next one to send. `done`: those that already had their try in this round. One behind an unanswered one has to wait for it. */
export const nextEntry = (queue: Entry[], done: ReadonlySet<string>) =>
  queue.find((e, i) => isOpen(e) && !done.has(e.client_id) && !queue.slice(0, i).some((x) => isOpen(x) && same(x, e)));

/** Kept before it is sent, or a lost answer would look as if it had never been sent. */
export const markTried = (queue: Entry[], id: string): Entry[] => queue.map((e) => (e.client_id === id ? { ...e, state: "tried" } : e));

/** What the server made of a save: without those it left out, and on leave who was sent as absent but has approved leave. */
export function takenMarks(marks: OneMark[], { left_out, leave_instead = [] }: Schema["SavedRegister"]): OneMark[] {
  return marks.filter((x) => !left_out.includes(x.id)).map((x) => (leave_instead.includes(x.id) ? { ...x, mark: "LEAVE" } : x));
}

/** The server has it. A newer one behind it goes on from there. */
export function markTaken(queue: Entry[], id: string, saved: Schema["SavedRegister"]): Entry[] {
  const it = queue.find((e) => e.client_id === id);
  if (!it) return queue;
  return queue.flatMap((e): Entry[] => {
    if (e === it) {
      const { left_out, leave_instead = [] } = saved;
      return left_out.length || leave_instead.length ? [{ ...e, marks: [], state: "left_out", left_out, leave_instead }] : [];
    }
    if (!same(e, it)) return [e];
    // The new answer says again who was left out
    if (e.state === "left_out") return [];
    return [isOpen(e) ? { ...e, based_on: saved.version } : e];
  });
}

/** The server did not take it. Of a refused one and a newer one behind it only the newer one is kept. */
export function markFailed(queue: Entry[], id: string, code: string): Entry[] {
  const it = queue.find((e) => e.client_id === id);
  if (!it || LATER.includes(code)) return queue;
  const newest = queue.findLast((e) => isOpen(e) && same(e, it)) ?? it;
  return queue.flatMap((e): Entry[] => (e === newest ? [{ ...e, state: "refused", code }] : e === it ? [] : [e]));
}

export const dropEntry = (queue: Entry[], id: string) => queue.filter((e) => e.client_id !== id);
