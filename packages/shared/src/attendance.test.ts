import i18n from "i18next";
import { expect, test } from "vitest";
import {
  addDays, addEntry, addMonths, clockError, countMarks, dayText, differences, dropEntry, indiaDay, isOlder, keep, markFailed, markTaken, markTried, messages, monthGrid,
  monthText, nextEntry, notPresent, onDay, openEntry, refusedEntry, startMark, stopsSending, takenMarks, unsent, weekdayText, withMarks, type Entry, type Register, type RegisterRow,
} from "./attendance";

const none: ReadonlySet<string> = new Set();
const save = (client_id: string, more: Partial<Entry> = {}): Entry => ({
  client_id, section_id: 5, label: "5-A", on: "2026-12-28", marked_at: "2026-12-28T03:00:00Z", based_on: null, marks: [{ id: 1, mark: "ABSENT" }], state: "waiting", ...more,
});
const row = (id: number, mark: RegisterRow["mark"] = null): RegisterRow => ({ id, student_id: String(id), name: `Child ${id}`, roll_no: id, mark, on_leave: false });
const register = (more: Partial<Register> = {}): Register => ({
  now: "2026-12-28T03:00:00Z", today: "2026-12-28", section_id: 5, class_name: "5", section_name: "A", on: "2026-12-28",
  version: 7, saved: { at: "2026-12-28T03:00:00Z", by: "Ravi", corrected: false }, may: "SAVE", students: [row(1, "ABSENT"), row(2, "PRESENT")], ...more,
});

test("the day changes at midnight in India", () => {
  expect(indiaDay(Date.parse("2026-12-28T18:29:59Z"))).toBe("2026-12-28");
  expect(indiaDay(Date.parse("2026-12-28T18:30:00Z"))).toBe("2026-12-29");
});

test("a phone with a wrong clock still knows the day", () => {
  // Two days behind
  const phone = Date.parse("2026-12-26T04:00:00Z");
  const error = clockError("2026-12-28T04:00:00Z", phone);
  expect(indiaDay(phone + error)).toBe("2026-12-28");
  expect(indiaDay(phone + 20 * 3_600_000 + error)).toBe("2026-12-29");
});

test("days and months go on over the end of a year", () => {
  expect([addDays("2026-12-31", 1), addDays("2028-03-01", -1)]).toEqual(["2027-01-01", "2028-02-29"]);
  expect([addMonths("2026-12", 1), addMonths("2026-01", -1)]).toEqual(["2027-01", "2025-12"]);
  expect(dayText("2026-12-05")).toBe("05/12/2026");
});

test("days have names in both languages", async () => {
  await i18n.init({ lng: "en" });
  expect([weekdayText("2026-12-28"), monthText("2026-12")]).toEqual(["Monday", "December 2026"]);
  await i18n.changeLanguage("hi");
  expect([weekdayText("2026-12-28"), monthText("2026-12")]).toEqual(["सोमवार", "दिसंबर 2026"]);
});

test("a month stands in weeks that begin on Monday", () => {
  const december = monthGrid("2026-12");
  expect(december[0]).toEqual([null, "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
  expect(december.at(-1)).toEqual(["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", null, null, null]);
  // Begins on a Monday and has four full weeks
  expect(monthGrid("2027-02").flat()).toEqual(Array.from({ length: 28 }, (_, i) => `2027-02-${String(i + 1).padStart(2, "0")}`));
  // Begins on a Sunday
  expect(monthGrid("2026-11")).toHaveLength(6);
  for (const m of ["2026-12", "2027-02", "2026-11"]) for (const week of monthGrid(m)) expect(week).toHaveLength(7);
});

test("a kept list is used as it is on its day, and empty on a new one", () => {
  const kept = keep(register());
  expect(onDay(kept, "2026-12-28")).toBe(kept);
  const next = onDay({ ...kept, may: "NO" }, "2026-12-29")!;
  expect(next).toMatchObject({ on: "2026-12-29", version: null, saved: null, may: "SAVE" });
  expect(next.students.map((x) => x.mark)).toEqual([null, null]);
  // Leave is known for its own day only
  const away = { ...kept, students: kept.students.map((x) => ({ ...x, on_leave: true })) };
  expect(onDay(away, "2026-12-29")!.students.map((x) => x.on_leave)).toEqual([false, false]);
  expect(onDay(kept, "2026-12-27")).toBeNull();
});

test("a day without school ends with the day", () => {
  const sunday = keep(register({ version: null, saved: null, may: "NO", closed: {} }));
  expect(onDay(sunday, "2026-12-28")).toMatchObject({ may: "NO", closed: {} });
  expect(onDay(sunday, "2026-12-29")).toMatchObject({ may: "SAVE", closed: null });
});

test("names of children who have left stay on the phone for a while", () => {
  const first = keep(register());
  const second = keep(register({ students: [row(2)] }), first);
  expect(second.gone.map((x) => x.id)).toEqual([1]);
  expect(keep(register({ students: [row(2)] }), second).gone.map((x) => x.id)).toEqual([1]);
  expect(keep(register(), second).gone).toEqual([]);
});

test("an answer from before the last save is known by its version", () => {
  expect(isOlder({ version: null }, { version: 7 })).toBe(true);
  expect(isOlder({ version: 7 }, { version: 7 })).toBe(false);
  expect(isOlder({ version: 8 }, { version: null })).toBe(false);
});

test("nobody marked: all present. Marked: a new child has no mark", () => {
  expect(startMark(row(1), false)).toBe("PRESENT");
  expect(startMark(row(1), true)).toBeNull();
  expect(startMark(row(1, "LATE"), true)).toBe("LATE");
  const away = { ...row(1), on_leave: true };
  expect([startMark(away, false), startMark(away, true), startMark({ ...away, mark: "PRESENT" }, false)]).toEqual(["LEAVE", null, "PRESENT"]);
});

test("two registers are compared child by child", () => {
  const mine = [{ id: 1, mark: "PRESENT" as const }, { id: 2, mark: "ABSENT" as const }, { id: 3, mark: null }, { id: 9, mark: "ABSENT" as const }];
  const there = [row(1, "ABSENT"), row(2, "ABSENT"), row(3, "LATE"), row(4, "PRESENT")];
  expect(differences(mine, there).map((x) => [x.row.id, x.mine, x.there])).toEqual([[1, "PRESENT", "ABSENT"], [3, null, "LATE"]]);
  expect(countMarks(there)).toEqual({ present: 1, absent: 2, late: 1, half_day: 0, leave: 0 });
  expect(withMarks(there, mine).map((x) => x.mark)).toEqual(["PRESENT", "ABSENT", null, "PRESENT"]);
});

test("only parents of newly absent children get a message, and those of children who are not absent any more", () => {
  const m = messages([{ id: 1, mark: "ABSENT" }, { id: 2, mark: "ABSENT" }, { id: 3, mark: "LATE" }], [row(1, "ABSENT"), row(2, "PRESENT"), row(3, "ABSENT")]);
  expect([m.absent.map((x) => x.id), m.notAnyMore.map((x) => x.id)]).toEqual([[2], [3]]);
});

test("whom to tell the office about: names where the phone has them, the others counted", () => {
  const mine = [{ id: 1, mark: "PRESENT" as const }, { id: 2, mark: "ABSENT" as const }, { id: 3, mark: null }, { id: 4, mark: "ABSENT" as const }, { id: 5, mark: "ABSENT" as const }];
  const { named, counted } = notPresent(mine, [row(1), row(2, "PRESENT")]);
  expect(named.map((x) => [x.row.name, x.mark])).toEqual([["Child 2", "ABSENT"]]);
  expect(counted).toEqual([{ mark: "ABSENT", n: 2 }, { mark: null, n: 1 }]);
  expect(notPresent([{ id: 1, mark: "PRESENT" }], [])).toEqual({ named: [], counted: [] });
});

test("a newer save takes the place of one that was never sent", () => {
  const q = addEntry(addEntry(addEntry([], save("a")), save("b")), save("other", { section_id: 6 }));
  expect(q.map((e) => e.client_id)).toEqual(["b", "other"]);
  // The same section on another day is another register
  expect(addEntry(q, save("c", { on: "2026-12-29" }))).toHaveLength(3);
});

test("one that was tried is never changed, and at most one waits behind it", () => {
  let q = markTried(addEntry([], save("a")), "a");
  q = addEntry(addEntry(q, save("b")), save("c"));
  expect(q.map((e) => [e.client_id, e.state])).toEqual([["a", "tried"], ["c", "waiting"]]);
  expect(openEntry(q, save(""))?.client_id).toBe("c");
  // The first is asked again, the one behind it has to wait, also when the first had its try
  expect(nextEntry(q, none)?.client_id).toBe("a");
  expect(nextEntry(q, new Set(["a"]))).toBeUndefined();
  expect(nextEntry(addEntry(q, save("d", { section_id: 6 })), new Set(["a"]))?.client_id).toBe("d");
});

test("after an answer the next save goes on from the new version", () => {
  const q = markTaken(addEntry(markTried([save("a")], "a"), save("b")), "a", { version: 9, left_out: [], leave_instead: [] });
  expect(q).toEqual([save("b", { based_on: 9 })]);
  expect(markTaken(q, "a", { version: 10, left_out: [], leave_instead: [] })).toBe(q);
});

test("whose mark was not taken stays until it was seen, without names or marks", () => {
  let q = markTaken([save("a", { state: "tried" }), save("b")], "a", { version: 9, left_out: [1] });
  expect(q[0]).toMatchObject({ client_id: "a", state: "left_out", left_out: [1], marks: [] });
  expect(unsent(q).map((e) => e.client_id)).toEqual(["b"]);
  expect(nextEntry(q, none)?.client_id).toBe("b");
  // Only once, not for each save
  q = markTaken(q, "b", { version: 10, left_out: [1] });
  expect(q.map((e) => e.client_id)).toEqual(["b"]);
  expect(dropEntry(q, "b")).toEqual([]);
});

test("who was sent as absent and is on leave is told, until it was seen", () => {
  const saved = { version: 9, left_out: [], leave_instead: [1] };
  const q = markTaken([save("a", { state: "tried" })], "a", saved);
  expect(q[0]).toMatchObject({ state: "left_out", left_out: [], leave_instead: [1], marks: [] });
  expect(unsent(q)).toEqual([]);
  expect(takenMarks([{ id: 1, mark: "ABSENT" }, { id: 2, mark: "ABSENT" }], saved)).toEqual([{ id: 1, mark: "LEAVE" }, { id: 2, mark: "ABSENT" }]);
  // An answer of a server from before
  const old = { version: 9, left_out: [] } as unknown as Parameters<typeof markTaken>[2];
  expect(markTaken([save("a", { state: "tried" })], "a", old)).toEqual([]);
  expect(takenMarks([{ id: 1, mark: "ABSENT" }], old)).toEqual([{ id: 1, mark: "ABSENT" }]);
});

test("a list kept by an older app says nothing about leave, and works", () => {
  expect(startMark({ id: 1, mark: null } as RegisterRow, false)).toBe("PRESENT");
});

test("without internet or with a server that is ill, everything stays", () => {
  const q = [save("a", { state: "tried" }), save("b")];
  for (const code of ["offline", "server_error", "unknown", "signed_out", "change_password_first"]) expect(markFailed(q, "a", code)).toBe(q);
});

test("what was refused stays with its code, and is not sent again", () => {
  const q = markFailed([save("a", { state: "tried" })], "a", "attendance_changed");
  expect(refusedEntry(q, save(""))).toMatchObject({ client_id: "a", code: "attendance_changed" });
  expect([openEntry(q, save("")), nextEntry(q, none)]).toEqual([undefined, undefined]);
  // Sending the own one after all takes its place
  expect(addEntry(q, save("b", { based_on: 9 })).map((e) => e.client_id)).toEqual(["b"]);
});

test("a holiday that the phone did not know: the save is refused, not tried again and again", () => {
  const q = markFailed([save("a", { state: "tried" }), save("b", { section_id: 6 })], "a", "school_closed");
  expect(refusedEntry(q, save(""))?.code).toBe("school_closed");
  expect([stopsSending("school_closed"), nextEntry(q, none)?.client_id]).toEqual([false, "b"]);
});

test("a refused one with a newer one behind it: only the newer one is kept", () => {
  const q = markFailed([save("a", { state: "tried" }), save("b"), save("c", { section_id: 6 })], "a", "attendance_closed");
  expect(q.map((e) => [e.client_id, e.state, e.code])).toEqual([["b", "refused", "attendance_closed"], ["c", "waiting", undefined]]);
});
