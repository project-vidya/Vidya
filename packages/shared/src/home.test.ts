import i18n from "i18next";
import { expect, test } from "vitest";
import type { ClassCard, Coming } from "./classes";
import type { Schema } from "./client";
import {
  startsWithChild, todayStatus,
  aboutChild, extraToday, givenThisWeek, glance, homeBlocks, laterLine, newCirculars, rolesAs, splitTiles, takenText, takesAttendance, todayHomework, todayLast, todayMark, homeAs, usesBoth, weekStart,
} from "./home";
import { textSettings } from "./text";
import type { Period } from "./timetable";

void i18n.init({ ...textSettings, lng: "en" });

type Me = Pick<Schema["Me"], "roles" | "rights" | "modules">;
const right = (permission: Schema["Permission"]): Schema["Right"] => ({ permission, reach: "SCHOOL" } as Schema["Right"]);
const me = (roles: Schema["Role"][], rights: Schema["Permission"][] = []): Me => ({ roles, rights: rights.map(right), modules: ["ATTENDANCE", "TIMETABLE", "ASSIGNMENTS"] });

// A Wednesday
const TODAY = "2026-12-30";

test("a teacher visiting a child's home opens the child pages, but a class link still opens that class", () => {
  const both = me(["TEACHER", "PARENT"]);
  expect(startsWithChild(both, "family")).toBe(true);
  expect(startsWithChild(both, "family", 8)).toBe(false);
  expect(startsWithChild(both, "staff")).toBe(false);
  expect(startsWithChild(both, undefined)).toBe(false);
  expect(startsWithChild(me(["TEACHER"]), "family")).toBe(false);
  expect(startsWithChild(me(["STUDENT"]), undefined)).toBe(true);
  expect(startsWithChild(me(["PARENT"]), "staff")).toBe(true);
});

test("Today distinguishes waiting, failed, offline and background refresh from a successful empty result", () => {
  const done = { isPending: false, isError: false, isPaused: false, isFetching: false };
  expect(todayStatus(done)).toBe("ready");
  expect(todayStatus({ ...done, isFetching: true })).toBe("ready");
  expect(todayStatus({ ...done, isPending: true, isFetching: true })).toBe("loading");
  expect(todayStatus({ ...done, isPending: true, isPaused: true })).toBe("retry");
  expect(todayStatus({ ...done, isError: true })).toBe("retry");
  expect(todayStatus({ ...done, isError: true, isFetching: true })).toBe("loading");
});

test("a login that is staff and family chooses, all others have one way", () => {
  const both = me(["TEACHER", "PARENT"]);
  expect([usesBoth(both), usesBoth(me(["TEACHER", "ACCOUNTANT"])), usesBoth(me(["PARENT"]))]).toEqual([true, false, false]);
  expect([homeAs(both), homeAs(both, "family"), homeAs(me(["PARENT"]), "staff"), homeAs(me(["DRIVER"]), "family")]).toEqual(["staff", "family", "family", "staff"]);
  expect(rolesAs(both, "family")).toEqual(["PARENT"]);
  expect(rolesAs(both, "staff")).toEqual(["TEACHER"]);
  expect(rolesAs(me(["TEACHER", "ACCOUNTANT"]), "family")).toEqual(["TEACHER", "ACCOUNTANT"]);
});

test("each person gets the blocks of home that fit them, in order", () => {
  expect(homeBlocks(me(["PARENT"]), "family")).toEqual(["today", "tiles", "children", "actions"]);
  expect(homeBlocks(me(["STUDENT"]), "staff")).toEqual(["today", "tiles", "children", "actions"]);
  expect(homeBlocks(me(["TEACHER"]), "staff")).toEqual(["classes", "tiles", "actions"]);
  expect(homeBlocks(me(["TEACHER", "PARENT"]), "staff")).toEqual(["classes", "tiles", "actions"]);
  expect(homeBlocks(me(["TEACHER", "PARENT"]), "family")).toEqual(["today", "tiles", "children", "actions"]);
  expect(homeBlocks(me(["TEACHER", "ACCOUNTANT"]), "staff")).toEqual(["classes", "fees", "tiles", "actions"]);
  expect(homeBlocks(me(["ACCOUNTANT"]), "staff")).toEqual(["fees", "tiles", "actions"]);
  expect(homeBlocks(me(["PRINCIPAL"], ["SEE_SCHOOL"]), "staff")).toEqual(["school", "classes", "tiles", "numbers", "actions"]);
  expect(homeBlocks(me(["PRINCIPAL", "TEACHER"], ["SEE_SCHOOL"]), "staff")).toEqual(["classes", "school", "tiles", "numbers", "actions"]);
  expect(homeBlocks(me(["SCHOOL_ADMIN"], ["SEE_SCHOOL", "MANAGE_LOGINS"]), "staff")).toEqual(["passwords", "classes", "tiles", "numbers", "actions"]);
  expect(homeBlocks(me(["DRIVER"]), "staff")).toEqual(["tiles", "actions"]);
});

test("six tiles stand on home, the rest under More, and a family's Today tiles go last", () => {
  expect(splitTiles([1, 2, 3, 4, 5, 6])).toEqual({ shown: [1, 2, 3, 4, 5, 6], more: [] });
  expect(splitTiles([1, 2, 3, 4, 5, 6, 7, 8])).toEqual({ shown: [1, 2, 3, 4, 5, 6], more: [7, 8] });
  const keys = ["attendance", "bus", "homework", "notices", "timetable"].map((key) => ({ key }));
  expect(todayLast(keys).map((x) => x.key)).toEqual(["bus", "timetable", "attendance", "homework", "notices"]);
});

test("the mark of today, a day without school, or not marked yet", () => {
  expect(todayMark({ days: [{ on: TODAY, mark: "LATE" }], closed: [] }, TODAY)).toEqual({ mark: "LATE" });
  expect(todayMark({ days: [], closed: [{ on: TODAY, title: "Holi" }] }, TODAY)).toEqual({ closed: { on: TODAY, title: "Holi" } });
  expect(todayMark({ days: [{ on: "2026-12-29", mark: "ABSENT" }], closed: [] }, TODAY)).toBeNull();
});

test("today's homework follows the subjects of the day, and homework of another subject comes after", () => {
  const periods: Period[] = [{ id: 2, name: "Period 2", starts_at: "09:10", ends_at: "09:50", is_break: false }, { id: 1, name: "Period 1", starts_at: "08:30", ends_at: "09:10", is_break: false }];
  // Sorted by the order of `periods`, which the server gives by time
  const lessons = [
    { weekday: 3, period_id: 1, subject: "Maths" }, { weekday: 3, period_id: 2, subject: "Hindi", subject_hi: "हिन्दी" }, { weekday: 4, period_id: 1, subject: "Science" },
  ];
  const rows = [
    { id: 1, given_on: TODAY, subject: "Maths", title: "Page 12" }, { id: 2, given_on: TODAY, subject: "Art", title: "Draw a tree" },
    { id: 3, given_on: "2026-12-29", subject: "Hindi", title: "Old one" }, { id: 4, given_on: TODAY, subject: "Maths", title: "Table of 7" },
  ];
  expect(todayHomework({ periods, lessons }, rows, TODAY)).toEqual([
    { subject: { name: "Hindi", name_hi: "हिन्दी" }, titles: [] },
    { subject: { name: "Maths", name_hi: undefined }, titles: ["Page 12", "Table of 7"] },
    { subject: { name: "Art", name_hi: undefined }, titles: ["Draw a tree"] },
  ]);
  expect(todayHomework({ periods: [], lessons: [] }, [], TODAY)).toEqual([]);
});

test("new circulars show their number and the newest title", () => {
  const row = (id: number, title: string, read = false) => ({ id, title, body: "", kind: "manual", created_at: "", read_at: read ? "x" : null });
  expect(newCirculars({ unseen: 0, rows: [row(1, "a", true)] })).toBeNull();
  expect(newCirculars({ unseen: 2, rows: [row(3, "Holiday"), row(2, "PTM"), row(1, "old", true)] })).toEqual({ n: 2, latest: "Holiday" });
  expect([aboutChild({ kind: "absent" }), aboutChild({ kind: "homework" }), aboutChild({ kind: "manual" }), aboutChild({ kind: "substitute" })]).toEqual([true, true, false, false]);
});

test("homework of this week counts from Monday in India", () => {
  expect(weekStart(TODAY)).toBe("2026-12-28");
  expect(weekStart("2026-12-28")).toBe("2026-12-28");
  expect(weekStart("2027-01-03")).toBe("2026-12-28");
  const rows = [
    { section_id: 1, created_at: "2026-12-28T00:10:00Z" }, { section_id: 1, created_at: "2026-12-30T05:00:00Z" },
    // Monday 00:30 in India
    { section_id: 2, created_at: "2026-12-27T19:00:00Z" },
    // Sunday evening in India: last week
    { section_id: 2, created_at: "2026-12-27T15:00:00Z" },
  ];
  expect([...givenThisWeek(rows, TODAY)]).toEqual([[1, 2], [2, 1]]);
});

const counts = (present: number, absent = 0): Schema["Counts"] => ({ present, absent, late: 0, half_day: 0, leave: 0 });
const card = (attendance: ClassCard["attendance"], closed?: ClassCard["closed"]) => ({ attendance, closed });
const saved = (present: number, absent: number, without = 0) => ({ counts: counts(present, absent), without, saved: { at: "", by: "" }, may: "NO" }) as unknown as ClassCard["attendance"];
const open = { counts: counts(0), without: 30, saved: null, may: "NO" } as unknown as ClassCard["attendance"];

test("a class teacher sees whether attendance is taken, and how many came", () => {
  expect(takenText(card(open))).toBe("Not taken yet today");
  expect(takenText(card(saved(28, 2)))).toBe("Present 28 of 30");
  expect(takenText(card(open, { title: "Holi" }))).toBeUndefined();
  expect(takenText(card(null))).toBeUndefined();
  expect([takesAttendance({ class_teacher_is_me: true, parts: ["ATTENDANCE"] }), takesAttendance({ class_teacher_is_me: false, parts: ["ATTENDANCE"] }), takesAttendance(undefined)]).toEqual([true, false, false]);
});

test("the principal sees how many came of those marked, and how many classes wait", () => {
  expect(glance([card(saved(28, 2)), card(saved(19, 1, 1)), card(open), card(open, { title: "Holi" }), card(null)])).toEqual({ came: 47, all: 51, notMarked: 1 });
});

test("a lesson for somebody who is away is the extra period, the others make one line", () => {
  const period: Period = { id: 5, name: "Period 5", starts_at: "11:00", ends_at: "11:40", is_break: false };
  const lesson = { weekday: 3, period_id: 5, section_id: 1, class_name: "3", section_name: "B", subject_id: 1, subject: "Science" };
  const rest: Coming[] = [
    { on: TODAY, period, lesson: { ...lesson, instead_of: "Sunita Iyer" }, now: false },
    { on: TODAY, period: { ...period, starts_at: "12:00" }, lesson: { ...lesson, class_name: "7", section_name: "A" }, now: false },
  ];
  expect(extraToday(rest, TODAY).map((x) => x.lesson.instead_of)).toEqual(["Sunita Iyer"]);
  expect(laterLine(rest)).toMatch(/^11:00.* 3-B, 12:00.* 7-A$/);
});
