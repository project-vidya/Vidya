import i18n from "i18next";
import { addDays } from "./attendance";
import type { Schema } from "./client";
import { localTitle } from "./text";

export type SchoolCalendar = Schema["SchoolCalendar"];
export type CalendarEntry = Schema["CalendarEntry"];

/** What stands in the calendar from one day to another, both included. */
export const entriesIn = (entries: CalendarEntry[], from: string, to: string) => entries.filter((e) => e.from_date <= to && e.to_date >= from);

export type DayLook = "HOLIDAY" | "DAY_OFF" | "SCHOOL_DAY";
/** How a day looks. Without `look` it is an ordinary one. `more`: there is an event, or some of the classes shown have a holiday. */
export function calendarDay({ entries, closed }: Pick<SchoolCalendar, "entries" | "closed">, on: string) {
  const here = entriesIn(entries, on, on);
  const has = (kind: CalendarEntry["kind"]) => here.some((e) => e.kind === kind);
  // The server has decided what goes before what
  const off = closed.find((x) => x.on === on);
  const look: DayLook | null = off ? (off.entry_id ? "HOLIDAY" : "DAY_OFF") : has("SCHOOL_DAY") ? "SCHOOL_DAY" : null;
  return { look, more: has("EVENT") || (!look && has("HOLIDAY")), entries: here };
}

/** Why there is no school: the name of the holiday, or that it is a weekly day off. */
export const whyClosed = (x: Schema["Closed"]) => localTitle(x) || i18n.t("calendar.DAY_OFF");

type Closed = Schema["MyClosedDay"];
/** The holidays among days without school, oldest first: days of one name that follow each other are one. */
export function holidays(closed: Closed[]) {
  const found: (Closed & { to: string })[] = [];
  for (const x of closed) {
    const last = found.at(-1);
    if (!x.title) continue;
    if (last?.title === x.title && addDays(last.to, 1) === x.on) last.to = x.on;
    else found.push({ ...x, to: x.on });
  }
  return found;
}
