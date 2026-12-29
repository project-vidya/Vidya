import { allMarks, type Mark } from "./attendance";
import type { Schema } from "./client";

export type StaffDay = Schema["StaffDay"];
export type StaffDayRow = Schema["StaffDayRow"];
/** By `user_id`, only those whose mark is another one than the day starts with. `null`: no mark */
export type StaffMarks = Record<number, Mark | null>;

/** On approved leave the whole day: there is nothing to mark. */
export const isOnLeave = (p: Pick<StaffDayRow, "leave">) => !!p.leave && !p.leave.half;

/** Whoever is marked as here on a day of whole leave has none on it, as the server has it. */
const isHere = (mark: Mark | null) => mark === "PRESENT" || mark === "LATE" || mark === "HALF_DAY";

/** The marks that somebody can get. With half a day of leave the mark is about the other half. A leave from the time when it was still marked here stays until it becomes another mark. While the school does not have the part Staff leave, nobody could cancel a leave, so it stands in the way of no mark. */
export const staffOffers = (d: Pick<StaffDay, "has_leave">, p: Pick<StaffDayRow, "leave" | "mark">): Mark[] =>
  isOnLeave(p) && d.has_leave ? [] : allMarks.filter((mark) => mark === p.mark || !((mark === "LEAVE" && d.has_leave) || (mark === "HALF_DAY" && p.leave?.half)));

/** Before the first save everybody stands on present who is not on leave. Not on a day without school: there only those who worked get a mark. */
export const staffStart = (d: Pick<StaffDay, "saved" | "closed">, p: StaffDayRow): Mark | null => p.mark ?? (d.saved || d.closed || isOnLeave(p) ? null : "PRESENT");

/** What stands on the screen for somebody */
export const staffMark = (d: Pick<StaffDay, "saved" | "closed">, marks: StaffMarks, p: StaffDayRow): Mark | null =>
  p.user_id in marks ? marks[p.user_id]! : staffStart(d, p);

/** How many have each mark, as the server counts them: approved leave counts too, half a day of it as 0.5, and the mark beside it as the other half. `NONE`: neither a mark nor leave */
export function staffCounts(d: Pick<StaffDay, "saved" | "closed" | "people">, marks: StaffMarks): Record<Mark | "NONE", number> {
  const n = { PRESENT: 0, ABSENT: 0, LATE: 0, HALF_DAY: 0, LEAVE: 0, NONE: 0 };
  for (const p of d.people) {
    const mark = staffMark(d, marks, p);
    if (isOnLeave(p) && !isHere(mark)) n.LEAVE++;
    // The old mark says the whole day already
    else if (p.leave?.half && mark !== "LEAVE") {
      n.LEAVE += 0.5;
      n[mark ?? "NONE"] += mark ? 0.5 : 1;
    } else n[mark ?? "NONE"]++;
  }
  return n;
}

/** For whom these marks are different from what the day starts with */
export const staffDiffering = (d: Pick<StaffDay, "saved" | "closed" | "people">, marks: StaffMarks) =>
  d.people.filter((p) => p.user_id in marks && marks[p.user_id] !== staffStart(d, p));

/** With one more mark. The one that the day starts with is no change. */
export function withStaffMark(d: Pick<StaffDay, "saved" | "closed">, marks: StaffMarks, p: StaffDayRow, mark: Mark | null): StaffMarks {
  const { [p.user_id]: _, ...rest } = marks;
  return mark === staffStart(d, p) ? rest : { ...rest, [p.user_id]: mark };
}

export type StaffChange = { person: StaffDayRow; from: Mark | null; to: Mark | null };
/** What a save sends: whose mark is another one than the server has. On a new day that is everybody with a mark. */
export const staffChanges = (d: Pick<StaffDay, "saved" | "closed" | "people">, marks: StaffMarks): StaffChange[] =>
  d.people.map((person) => ({ person, from: person.mark ?? null, to: staffMark(d, marks, person) })).filter((x) => x.from !== x.to);

/** Whether every word of `text` stands somewhere in name, ID, job title or `roles`, the names of the roles */
export function isFound(p: Pick<StaffDayRow, "name" | "login_id" | "job_title">, roles: string, text: string) {
  const all = [p.name, p.login_id, p.job_title, roles].join(" ").toLowerCase();
  return text.toLowerCase().split(/\s+/).every((word) => all.includes(word));
}
