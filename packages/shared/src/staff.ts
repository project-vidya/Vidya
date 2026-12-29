import type { Mark } from "./attendance";
import type { Schema } from "./client";

export type StaffDay = Schema["StaffDay"];
export type StaffDayRow = Schema["StaffDayRow"];
/** By `user_id`, only those whose mark is another one than the day starts with. `null`: no mark */
export type StaffMarks = Record<number, Mark | null>;

/** Before the first save everybody stands on present. Not on a day without school: there only those who worked get a mark. */
export const staffStart = (d: Pick<StaffDay, "saved" | "closed">, p: StaffDayRow): Mark | null => p.mark ?? (d.saved || d.closed ? null : "PRESENT");

/** What stands on the screen for somebody */
export const staffMark = (d: Pick<StaffDay, "saved" | "closed">, marks: StaffMarks, p: StaffDayRow): Mark | null =>
  p.user_id in marks ? marks[p.user_id]! : staffStart(d, p);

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
