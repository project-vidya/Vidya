import { expect, test } from "vitest";
import { aboutOf, aroundLeave, byAbsent, isAsked, leaveDates, leaveRuns, whoIsAway, withClientId, yearWith, type LeaveBalance } from "./leave";

const balance = (more: Partial<LeaveBalance> = {}): LeaveBalance => ({
  type_id: 1, name: "Casual leave", is_paid: true, counts_days_off: false, is_active: true, has: 10, own: false, used: 3, waiting: 2, left: 5, ...more,
});

test("one day stands there once", () => {
  expect(leaveDates({ from_date: "2027-01-05", to_date: "2027-01-05" })).toBe("05/01/2027");
  expect(leaveDates({ from_date: "2027-01-05", to_date: "2027-01-07" })).toBe("05/01/2027 - 07/01/2027");
});

test("the balance before and after a request does not count what else waits", () => {
  expect(aroundLeave([balance({ type_id: 2 }), balance({ waiting: 3.5 })], { type_id: 1, days: 1.5 })).toEqual({ before: 7, after: 5.5, others: 2 });
  // More than there is
  expect(aroundLeave([balance({ used: 9.5 })], { type_id: 1, days: 2 })).toEqual({ before: 0.5, after: -1.5, others: 0 });
  // Without a limit, or a kind that is gone
  expect(aroundLeave([balance({ has: null, left: null })], { type_id: 1, days: 2 })).toBeNull();
  expect(aroundLeave([], { type_id: 1, days: 2 })).toBeNull();
});

test("a second try after a lost answer finds the first one", () => {
  const asked = { type_id: 1, from_date: "2027-01-05", to_date: "2027-01-05", half: null, reason: "x" };
  const there = {
    id: 1, type_id: 1, type_name: "Casual leave", is_paid: true, from_date: "2027-01-05", to_date: "2027-01-05", days: 1, reason: "x", status: "PENDING" as const,
    created_at: "2027-01-01T04:00:00Z",
  };
  expect(isAsked([there], asked)).toBe(true);
  expect(isAsked([], asked)).toBe(false);
  expect(isAsked([{ ...there, half: "FIRST" }], asked)).toBe(false);
  expect(isAsked([{ ...there, to_date: "2027-01-06" }], asked)).toBe(false);
  // Refused before: a new one is a new one
  expect(isAsked([{ ...there, status: "REFUSED" }], asked)).toBe(false);
});

test("days of leave that follow each other are one, a half day stands alone", () => {
  const days = [{ on: "2027-01-05" }, { on: "2027-01-06" }, { on: "2027-01-07", half: "FIRST" as const }, { on: "2027-01-08" }, { on: "2027-01-11", half: null }];
  expect(leaveRuns(days).map((x) => [x.on, x.to, x.half])).toEqual([
    ["2027-01-05", "2027-01-06", null], ["2027-01-07", "2027-01-07", "FIRST"], ["2027-01-08", "2027-01-08", null], ["2027-01-11", "2027-01-11", null],
  ]);
});

test("who is away stands on each day of the month, only as far as it reaches", () => {
  const leave = (id: number, user_id: number, name: string, from_date: string, to_date: string, more = {}) => ({ id, user_id, name, from_date, to_date, status: "APPROVED" as const, half: null, ...more });
  const [whole, all] = [{ FIRST: "APPROVED", SECOND: "APPROVED" }, whoIsAway([
    leave(1, 7, "Ravi", "2026-12-30", "2027-01-04"),
    leave(2, 8, "Asha", "2027-01-05", "2027-01-05", { half: "FIRST" }),
    leave(3, 8, "Asha", "2027-01-05", "2027-01-05", { half: "SECOND", status: "PENDING" }),
    leave(4, 9, "Meena", "2027-01-31", "2027-02-02"),
    leave(5, 10, "Sunil", "2027-01-08", "2027-01-08", { status: "REFUSED" }),
  ], "2027-01-01", "2027-01-31", new Set(["2027-01-03"]))];
  expect(all.map((p) => [p.name, p.leaves.map((l) => l.id), p.days])).toEqual([
    ["Asha", [2, 3], { "2027-01-05": { FIRST: "APPROVED", SECOND: "PENDING" } }],
    ["Meena", [4], { "2027-01-31": whole }],
    ["Ravi", [1], { "2027-01-01": whole, "2027-01-02": whole, "2027-01-04": whole }],
  ]);
});

test("lessons to cover stand together for each teacher who is away", () => {
  const [ravi, asha] = [{ user_id: 1, name: "Ravi" }, { user_id: 2, name: "Asha" }];
  const all = byAbsent([{ n: 1, absent: ravi, covered_by: asha }, { n: 2, absent: asha }, { n: 3, absent: ravi, covered_by: null }]);
  expect(all.map((x) => [x.teacher.name, x.lessons.map((l) => l.n), x.covered])).toEqual([["Ravi", [1, 3], 1], ["Asha", [2], 0]]);
});

test("a message leads to its page, and every other one to none", () => {
  const about = (kind: string) => aboutOf({ kind });
  expect(["leave_request", "leave_taken_back", "leave_answer", "substitute", "payslip"].map(about)).toEqual(["LEAVE_REQUEST", "LEAVE_REQUEST", "LEAVE_ANSWER", "SUBSTITUTE", "PAYSLIP"]);
  expect(["student_leave_request", "student_leave_taken_back", "student_leave_answer"].map(about)).toEqual(["STUDENT_LEAVE_REQUEST", "STUDENT_LEAVE_REQUEST", "STUDENT_LEAVE_ANSWER"]);
  for (const other of ["manual", "absence", ""]) expect(about(other), other).toBeNull();
});

test("a request for a child keeps its ID until it says something else", () => {
  let n = 0;
  const ask = { student_id: 1, from_date: "2027-01-05", to_date: "2027-01-05", reason: "Fever" };
  const first = withClientId(undefined, ask, () => `id-${++n}`);
  expect(withClientId(first, ask, () => `id-${++n}`)).toEqual(first);
  expect(withClientId(first, { ...ask, to_date: "2027-01-06" }, () => `id-${++n}`).client_id).toBe("id-2");
});

test("a leave has the days of the school year it lies in", () => {
  const [old, now] = [{ starts_on: "2026-04-01", ends_on: "2027-03-31" }, { starts_on: "2027-04-01", ends_on: "2028-03-31" }];
  expect(["2027-03-31", "2027-04-01", "2028-03-31", "2028-04-01"].map((on) => yearWith([old, now], on))).toEqual([old, now, now, undefined]);
});
