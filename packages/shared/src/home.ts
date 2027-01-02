import i18n from "i18next";
import { addDays, indiaDay } from "./attendance";
import { cameToday, startsFromClasses, type ClassCard, type Coming } from "./classes";
import type { Schema } from "./client";
import { localName, number } from "./text";
import { timeText, weekdayOf, type Lesson, type Period } from "./timetable";

// What the first page of the app shows to whom. Who somebody is decides the blocks, what they may do decides the data in them.

type Role = Schema["Role"];
type Me = Pick<Schema["Me"], "roles" | "rights" | "modules">;
const FAMILY: Role[] = ["PARENT", "STUDENT"];
const has = (me: Me, permission: Schema["Permission"]) => me.rights.some((r) => r.permission === permission);

/** How a login that is both staff and family uses the app now. All others have only one way. */
export type Use = "staff" | "family";

export const isFamily = (me: Pick<Me, "roles">) => me.roles.some((r) => FAMILY.includes(r));
export const isStaff = (me: Pick<Me, "roles">) => me.roles.some((r) => !FAMILY.includes(r));
/** A teacher whose child studies here: "Use the app as" Teacher, or as Parent. */
export const usesBoth = (me: Pick<Me, "roles">) => isFamily(me) && isStaff(me);
/** What somebody is on home now. Only a login that is both chooses. */
export const homeAs = (me: Pick<Me, "roles">, chosen?: Use): Use => (usesBoth(me) ? (chosen ?? "staff") : isStaff(me) ? "staff" : "family");
/** Attendance, homework and timetable follow the home choice unless opened from a specific class. */
export const startsWithChild = (me: Pick<Me, "roles">, chosen: Use | undefined, section?: number) => !section && homeAs(me, chosen) === "family";
/** The roles that count on home, the other half of somebody who is both stays out. */
export const rolesAs = (me: Pick<Me, "roles">, use: Use) => (usesBoth(me) ? me.roles.filter((r) => FAMILY.includes(r) === (use === "family")) : me.roles);

export type HomeBlock =
  /** "People waiting for a new password" */
  | "passwords"
  /** The next lesson, the classes */
  | "classes"
  /** "Today at a glance" and "Waiting for you" */
  | "school"
  /** The fees of the day and the fee desk */
  | "fees"
  /** The Today card of the chosen child */
  | "today"
  | "tiles"
  /** The numbers of the whole school */
  | "numbers"
  /** The cards of the children, or the own one of a student */
  | "children"
  | "actions";

/** The blocks of home, from the top. A principal who teaches sees the own lessons first, then the school. */
export function homeBlocks(me: Me, use: Use): HomeBlock[] {
  if (homeAs(me, use) === "family") return ["today", "tiles", "children", "actions"];
  const is = (role: Role) => me.roles.includes(role);
  const classes = startsFromClasses(me);
  const school = is("PRINCIPAL") && has(me, "SEE_SCHOOL");
  const blocks: (HomeBlock | false)[] = [
    has(me, "MANAGE_LOGINS") && "passwords",
    school && !is("TEACHER") && "school",
    classes && "classes",
    school && is("TEACHER") && "school",
    is("ACCOUNTANT") && "fees",
    "tiles",
    has(me, "SEE_SCHOOL") && "numbers",
    // Only the half that is staff: the children are on the other one
    !usesBoth(me) && isFamily(me) && "children",
    "actions",
  ];
  return blocks.filter((x) => x !== false);
}

/** Whoever answers parents sees how many of their requests wait, in "Waiting for you". */
export const answersRequests = (me: Me) => has(me, "SEE_REQUESTS") && has(me, "ANSWER_REQUESTS") && me.modules.includes("REQUESTS");

// ---- Tiles

/** So many stand on home, the rest under More. */
export const MAIN_TILES = 6;

/** The first ones on home, the rest under More. */
export function splitTiles<T>(tiles: T[], n = MAIN_TILES): { shown: T[]; more: T[] } {
  return tiles.length <= n ? { shown: tiles, more: [] } : { shown: tiles.slice(0, n), more: tiles.slice(n) };
}

/** For a family the Today card leads there, so their tiles go to the end, under More. */
export const ON_TODAY = ["attendance", "homework", "notices"];
export const todayLast = <T extends { key: string }>(tiles: T[]) => [...tiles.filter((x) => !ON_TODAY.includes(x.key)), ...tiles.filter((x) => ON_TODAY.includes(x.key))];

// ---- The Today card of a child

type Update = { isPending: boolean; isError: boolean; isPaused: boolean; isFetching: boolean };

/** Keep each line independent. A paused request may be waiting for the phone to get back online. */
export function todayStatus(q: Update): "ready" | "loading" | "retry" {
  if (q.isPaused || (q.isError && !q.isFetching)) return "retry";
  return q.isPending || q.isError ? "loading" : "ready";
}

export type TodayMark = { mark: Schema["Mark"] } | { closed: Schema["MyClosedDay"] } | null;

/** The mark of today, or no school today, or `null`: not marked yet. */
export function todayMark(month: Pick<Schema["MyMonth"], "days" | "closed">, today: string): TodayMark {
  const day = month.days.find((x) => x.on === today);
  if (day) return { mark: day.mark };
  const closed = month.closed.find((x) => x.on === today);
  return closed ? { closed } : null;
}

type Subject = { name: string; name_hi?: string | null };
type Given = Pick<Schema["MyHomework"]["rows"]["rows"][number], "id" | "given_on" | "subject" | "subject_hi" | "title">;
export type SubjectToday = { subject: Subject; titles: string[] };

/**
 * Each subject of today's timetable with the homework given today, in the order of the day. Homework of a subject that has no lesson
 * today follows. A subject without homework has no titles. The homework says its subject by name, so they are matched by name.
 */
export function todayHomework(week: { periods: Period[]; lessons: Pick<Lesson, "weekday" | "period_id" | "subject" | "subject_hi">[] }, rows: Given[], today: string): SubjectToday[] {
  const order = new Map(week.periods.map((p, i) => [p.id, i]));
  const lessons = week.lessons.filter((l) => l.weekday === weekdayOf(today)).sort((a, b) => (order.get(a.period_id) ?? 0) - (order.get(b.period_id) ?? 0));
  const out: SubjectToday[] = [];
  const add = (subject: Subject) => {
    let x = out.find((y) => y.subject.name === subject.name);
    if (!x) out.push((x = { subject: { name: subject.name, name_hi: subject.name_hi }, titles: [] }));
    return x;
  };
  for (const l of lessons) add({ name: l.subject, name_hi: l.subject_hi });
  for (const r of rows.filter((x) => x.given_on === today)) add({ name: r.subject, name_hi: r.subject_hi }).titles.push(r.title);
  return out;
}

/** "New: 2, Holiday on Friday". `null`: nothing new. */
export function newCirculars(inbox: Pick<Schema["Inbox"], "rows" | "unseen">): { n: number; latest?: string } | null {
  if (!inbox.unseen) return null;
  return { n: inbox.unseen, latest: inbox.rows.find((r) => !r.read_at)?.title };
}

// ---- Circulars

/** School-wide notices stay separate from personal updates. */
const ABOUT_CHILD = ["absent", "absent_corrected", "homework", "student_leave_answer", "new_phone",
  "fee_receipt", "fee_receipt_cancelled", "fee_reminder", "report_card", "class_test", "class_test_result"];
export const aboutChild = (m: Pick<Schema["InboxRow"], "kind">) => ABOUT_CHILD.includes(m.kind);
/** Families see two tabs, those who only work here one list. */
export const circularTabs = (me: Pick<Me, "roles">) => isFamily(me);

// ---- The teacher

/** Monday of the week of a day */
export const weekStart = (on: string) => addDays(on, 1 - weekdayOf(on));

/** How many homework somebody gave in each section this week, Monday to today in India. */
export function givenThisWeek(rows: Pick<Schema["HomeworkRow"], "section_id" | "created_at">[], today: string): Map<number, number> {
  const from = weekStart(today);
  const n = new Map<number, number>();
  for (const r of rows) {
    const on = indiaDay(Date.parse(r.created_at));
    if (on >= from && on <= today) n.set(r.section_id, (n.get(r.section_id) ?? 0) + 1);
  }
  return n;
}

/** "Present 28 of 30", "Not taken yet today", or nothing for somebody who does not see it or a day without school. */
export function takenText(card: Pick<ClassCard, "attendance" | "closed">): string | undefined {
  const a = card.attendance;
  if (!a) return undefined;
  if (!a.saved) return card.closed ? undefined : i18n.t("homes.notTaken");
  const all = Object.values(a.counts).reduce((n, x) => n + x, 0) + a.without;
  return i18n.t("homes.present", { n: number(cameToday(a.counts)), all: number(all) });
}

/** Only the class teacher of that section takes attendance from home. */
export const takesAttendance = (card?: Pick<ClassCard, "class_teacher_is_me" | "parts">) => !!card?.class_teacher_is_me && card.parts.includes("ATTENDANCE");
/** Whoever may set homework there in at least one subject. */
export const givesHomework = (card?: Pick<ClassCard, "parts">) => !!card?.parts.includes("NEW_ASSIGNMENT");

/** What a teacher takes today instead of somebody who is away, and is not over yet. Out of `rest` of `comingLessons`. */
export const extraToday = (rest: Coming[], today: string) => rest.filter((x) => x.on === today && !!x.lesson.instead_of);

/** The other lessons of today in one line: "09:30 7-A, 10:10 8-A". */
export const laterLine = (rest: Coming[]) => rest.map((x) => `${timeText(x.period.starts_at)} ${x.lesson.class_name}-${x.lesson.section_name}`).join(", ");

// ---- The principal

/** "388 of 412 came to school", "3 classes not marked yet": of the sections whose attendance this person sees. */
export function glance(cards: Pick<ClassCard, "attendance" | "closed">[]): { came: number; all: number; notMarked: number } {
  let came = 0;
  let all = 0;
  let notMarked = 0;
  for (const { attendance: a, closed } of cards) {
    if (!a) continue;
    if (!a.saved) {
      if (!closed) notMarked++;
      continue;
    }
    came += cameToday(a.counts);
    all += Object.values(a.counts).reduce((n, x) => n + x, 0) + a.without;
  }
  return { came, all, notMarked };
}

/** The name of a subject in the language of the app */
export const subjectName = (x: SubjectToday) => localName(x.subject);
