import { expect, test } from "vitest";
import { isFound, staffChanges, staffDiffering, staffMark, withStaffMark, type StaffDay, type StaffDayRow } from "./staff";

const row = (user_id: number, mark: StaffDayRow["mark"] = null): StaffDayRow => ({
  user_id, login_id: `T${user_id}`, name: `Person ${user_id}`, job_title: null, roles: ["TEACHER"], is_active: true, mark,
});
type Day = Pick<StaffDay, "saved" | "closed" | "people">;
const day = (more: Partial<Day> = {}): Day => ({ people: [row(1), row(2), row(3)], ...more });
const saved = { at: "2026-12-28T03:00:00Z", by: "Office", corrected: false };
const sent = (d: Day, marks = {}) => staffChanges(d, marks).map((x) => [x.person.user_id, x.from, x.to]);

test("a new day begins with everybody present, and all of them are sent", () => {
  expect(sent(day())).toEqual([[1, null, "PRESENT"], [2, null, "PRESENT"], [3, null, "PRESENT"]]);
  // Somebody without any mark is left out
  expect(sent(day(), { 2: "ABSENT", 3: null })).toEqual([[1, null, "PRESENT"], [2, null, "ABSENT"]]);
});

test("a day without school begins with nobody marked, and only those who worked are sent", () => {
  const holiday = day({ closed: { title: "Diwali" } });
  expect(sent(holiday)).toEqual([]);
  expect(sent(holiday, { 2: "PRESENT" })).toEqual([[2, null, "PRESENT"]]);
});

test("of a saved day only the changes are sent, and nobody becomes present alone", () => {
  // Number 3 came to the list later
  const d = day({ saved, people: [row(1, "PRESENT"), row(2, "ABSENT"), row(3)] });
  expect(d.people.map((p) => staffMark(d, {}, p))).toEqual(["PRESENT", "ABSENT", null]);
  expect(sent(d)).toEqual([]);
  expect(sent(d, { 2: "LATE", 1: null })).toEqual([[1, "PRESENT", null], [2, "ABSENT", "LATE"]]);
  // A holiday that was marked all the same
  expect(sent({ ...d, closed: { title: "Diwali" } })).toEqual([]);
});

test("a mark that is put back is no change", () => {
  const [d, late] = [day(), row(2)];
  const marks = withStaffMark(d, {}, late, "LATE");
  expect(marks).toEqual({ 2: "LATE" });
  expect(withStaffMark(d, marks, row(3), null)).toEqual({ 2: "LATE", 3: null });
  expect(withStaffMark(d, marks, late, "PRESENT")).toEqual({});
  expect(withStaffMark(day({ closed: {} }), { 2: "PRESENT" }, late, null)).toEqual({});
});

test("after somebody else has saved: whose marks are different from what stands there now", () => {
  const now = day({ saved, people: [row(1, "PRESENT"), row(2, "LATE")] });
  // Number 9 is not in the list any more
  expect(staffDiffering(now, { 1: "PRESENT", 2: "ABSENT", 9: "ABSENT" }).map((p) => p.user_id)).toEqual([2]);
  expect(staffDiffering(now, { 1: "PRESENT", 2: "LATE" })).toEqual([]);
});

test("somebody is found by name, ID, job title and role, in any order", () => {
  const p = { name: "Ravi Sharma", login_id: "T12", job_title: "Maths teacher" };
  for (const text of ["ravi", "t12", "MATHS", "शिक्षक", " sharma  maths ", ""]) expect(isFound(p, "Teacher, शिक्षक", text), text).toBe(true);
  expect(isFound(p, "Teacher", "ravi driver")).toBe(false);
  expect(isFound({ ...p, job_title: null }, "", "null")).toBe(false);
});
