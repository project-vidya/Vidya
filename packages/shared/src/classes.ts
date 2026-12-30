import i18n from "i18next";
import { addDays } from "./attendance";
import { whyClosed } from "./calendar";
import type { Schema } from "./client";
import { localName, number } from "./text";
import { isOn, timeText, weekdayOf, type Period, type ShownLesson } from "./timetable";

// Everybody who works at a school starts from the classes: what goes on in them, and which lesson of the own comes next.

export type ClassCard = Schema["ClassCard"];
export type ClassPart = Schema["ClassPart"];
export type ActivityRow = Schema["ActivityRow"];

type Me = Pick<Schema["Me"], "roles" | "rights" | "modules">;
const has = (me: Me, permission: Schema["Permission"], module?: Schema["Module"]) => me.rights.some((r) => r.permission === permission) && (!module || me.modules.includes(module));

/** Whoever teaches, or sees more of the school than the own days, starts from the classes. A driver has none. Which ones, the server says. */
export const startsFromClasses = (me: Me) =>
  me.roles.includes("TEACHER") || has(me, "SEE_SCHOOL") || has(me, "SEE_STUDENTS") || has(me, "SEE_ATTENDANCE", "ATTENDANCE") || has(me, "SEE_HOMEWORK", "ASSIGNMENTS") || has(me, "SEE_TIMETABLE", "TIMETABLE");

/** Whether this teacher can have an own week. */
export const hasOwnWeek = (me: Me) => me.roles.includes("TEACHER") && me.modules.includes("TIMETABLE");

/** 5-A */
export const classLabel = (x: { class_name: string; section_name: string }) => `${x.class_name}-${x.section_name}`;

/** What this person can open there. The server leaves out what the school does not have. */
export const opens = (card: ClassCard, part: ClassPart) => card.parts.includes(part);

/** Whoever came, also late or for half a day */
export const cameToday = ({ present, late, half_day }: Schema["Counts"]) => present + late + half_day;

/** What a class has now, or else its next lesson of today. `now` is false for one that has not begun. */
export function classLesson<L extends { period_id: number }>(periods: Period[], lessons: L[], time: string): { period: Period; lesson: L; now: boolean } | undefined {
  for (const period of periods) {
    const lesson = period.ends_at > time && lessons.find((l) => l.period_id === period.id);
    if (lesson) return { period, lesson, now: isOn(period, time) };
  }
}

/** The attendance of today in a few words. Nothing for somebody who may not see it, or when there is nobody. */
export function attendanceText({ attendance: a, closed }: ClassCard): string | undefined {
  if (!a) return undefined;
  if (!a.saved) return closed ? whyClosed(closed) : i18n.t("classes.notMarked");
  const all = Object.values(a.counts).reduce((n, x) => n + x, 0) + a.without;
  return i18n.t("classes.came", { n: number(cameToday(a.counts)), all: number(all) });
}

/** What is on in a class, or comes next today: Now: Maths, Kavita Rani. Whoever takes it for somebody else is named instead. */
export function lessonText({ periods, today }: Schema["MyClasses"], card: ClassCard, on: string, time: string): string | undefined {
  // Loaded yesterday: that says nothing about today
  const x = today === on ? classLesson(periods, card.lessons, time) : undefined;
  if (!x) return undefined;
  const what = [localName({ name: x.lesson.subject, name_hi: x.lesson.subject_hi }), x.lesson.covered_by ?? x.lesson.teacher].filter(Boolean).join(", ");
  return `${x.now ? i18n.t("timetable.now") : timeText(x.period.starts_at)}: ${what}`;
}

/** Who the class teacher is. Nothing for somebody who is not told: then an empty name says nothing. */
export const teacherText = ({ class_teacher: name, mine }: ClassCard, me: Me): string | undefined =>
  name ? i18n.t("classes.teacher", { name }) : mine || has(me, "SEE_SCHOOL") || has(me, "SEE_STAFF") ? i18n.t("classes.noTeacher") : undefined;

export type Coming = { on: string; period: Period; lesson: ShownLesson; now: boolean };
type OwnWeek = Pick<Schema["MyTimetable"], "periods" | "lessons" | "covering">;

/** `covered_by` is only true on the next day with this weekday */
const DAYS_KNOWN = 7;
/** After so many days without a lesson nobody asks when the next one is */
const DAYS_AHEAD = 14;

/** The lessons of a teacher on one day by time, those taken for others too. */
function lessonsOn({ periods, lessons, covering }: OwnWeek, on: string, known: boolean): Coming[] {
  const own = lessons.filter((l) => l.weekday === weekdayOf(on)).map((l): ShownLesson => (known ? l : { ...l, covered_by: undefined }));
  const taken = covering.filter((c) => c.on === on).map(({ on: _, teacher, ...l }): ShownLesson => ({ ...l, weekday: weekdayOf(on), instead_of: teacher }));
  return periods.flatMap((period) => [...taken, ...own].filter((l) => l.period_id === period.id).map((lesson) => ({ on, period, lesson, now: false })));
}

/**
 * What a teacher has from now on: `first` is the lesson that is on or comes next, also on a later day, `rest` what else is left of today. A lesson
 * that somebody else takes stands in `rest` and is never the first. `isClosed`: no school on a day, for one section or for all.
 */
export function comingLessons(week: OwnWeek, today: string, time: string, isClosed: (on: string, section: number) => boolean): { first?: Coming; rest: Coming[] } {
  const open = (x: Coming) => !isClosed(x.on, x.lesson.section_id);
  const left = lessonsOn(week, today, true).filter((x) => open(x) && x.period.ends_at > time).map((x) => ({ ...x, now: isOn(x.period, time) }));
  const mine = (x: Coming) => !x.lesson.covered_by;
  let first = left.find(mine);
  const rest = left.filter((x) => x !== first);
  for (let n = 1; !first && n <= DAYS_AHEAD; n++) first = lessonsOn(week, addDays(today, n), n < DAYS_KNOWN).find((x) => open(x) && mine(x));
  return { first, rest };
}

/** Classes by name, for a school with many sections: 5 has 5-A and 5-B. In their order. */
export const classNames = (cards: ClassCard[]) => [...new Set(cards.map((x) => x.class_name))];

/** The subject of a new assignment for this class, when somebody teaches only one there. A class teacher may choose any, and still mostly sets the own one. */
export const ownSubject = (card?: Pick<ClassCard, "subjects">) => (card?.subjects.length === 1 ? card.subjects[0]!.id : undefined);
