import i18n from "i18next";
import { expect, test } from "vitest";
import { attendanceText, cameToday, classLesson, classNames, comingLessons, lessonText, ownSubject, startsFromClasses, teacherText, type ClassCard } from "./classes";
import { textSettings } from "./text";
import type { Lesson, Period } from "./timetable";

const period = (id: number, starts_at: string, ends_at: string, is_break = false): Period => ({ id, name: `Period ${id}`, starts_at, ends_at, is_break });
const periods = [period(1, "08:30", "09:10"), period(2, "09:10", "09:30", true), period(3, "09:30", "10:10"), period(4, "10:10", "10:50")];
const lesson = (weekday: number, period_id: number, more: Partial<Lesson> = {}): Lesson =>
  ({ weekday, period_id, section_id: 1, class_name: "5", section_name: "A", subject_id: 1, subject: "Maths", ...more });

test("a class shows its lesson of now, else the next one of today", () => {
  const lessons = [{ period_id: 1 }, { period_id: 4 }];
  const at = (time: string) => {
    const x = classLesson(periods, lessons, time);
    return x && [x.period.id, x.now];
  };
  expect([at("07:00"), at("08:30"), at("09:10"), at("10:10"), at("10:50")]).toEqual([[1, false], [1, true], [4, false], [4, true], undefined]);
  expect(classLesson([], lessons, "08:30")).toBeUndefined();
});

// A Wednesday
const TODAY = "2026-12-30";
const never = () => false;
const short = ({ first, rest }: ReturnType<typeof comingLessons>) => [first && [first.on, first.period.id, first.now], rest.map((x) => x.period.id)];

test("the lesson that is on comes first, then the rest of the day, and what is over is gone", () => {
  const week = { periods, lessons: [lesson(3, 1), lesson(3, 3), lesson(3, 4), lesson(5, 1)], covering: [] };
  expect(short(comingLessons(week, TODAY, "07:00", never))).toEqual([[TODAY, 1, false], [3, 4]]);
  expect(short(comingLessons(week, TODAY, "08:40", never))).toEqual([[TODAY, 1, true], [3, 4]]);
  expect(short(comingLessons(week, TODAY, "09:15", never))).toEqual([[TODAY, 3, false], [4]]);
  // After school the next day with a lesson that has school
  expect(short(comingLessons(week, TODAY, "10:50", never))).toEqual([["2027-01-01", 1, false], []]);
  expect(short(comingLessons(week, TODAY, "10:50", (on) => on === "2027-01-01"))).toEqual([["2027-01-06", 1, false], []]);
  expect(short(comingLessons({ ...week, lessons: [] }, TODAY, "08:40", never))).toEqual([undefined, []]);
});

test("a lesson for somebody else is there, and one that somebody else takes is never the next", () => {
  const { weekday: _, ...taken } = lesson(3, 3, { section_id: 2 });
  const week = { periods, lessons: [lesson(3, 1, { covered_by: "Amit" }), lesson(3, 4)], covering: [{ ...taken, on: TODAY, teacher: "Rekha" }] };
  const now = comingLessons(week, TODAY, "08:00", never);
  expect(short(now)).toEqual([[TODAY, 3, false], [1, 4]]);
  expect(now.first?.lesson.instead_of).toBe("Rekha");
  // Nobody else takes it a week later, and the other one is not mine then
  expect(short(comingLessons({ ...week, lessons: [lesson(3, 1, { covered_by: "Amit" })] }, TODAY, "11:00", never))).toEqual([["2027-01-06", 1, false], []]);
  // A section without school has no lesson
  expect(short(comingLessons(week, TODAY, "08:00", (_, section) => section === 2))).toEqual([[TODAY, 4, false], [1]]);
});

test("late is here, and a class stands once in the choice", () => {
  expect(cameToday({ present: 20, late: 2, half_day: 1, absent: 3, leave: 4 })).toBe(23);
  expect(classNames([{ class_name: "5" }, { class_name: "5" }, { class_name: "10" }] as ClassCard[])).toEqual(["5", "10"]);
});

test("a class says in a few words what goes on there", async () => {
  await i18n.init({ ...textSettings, lng: "en" });
  const counts = { present: 26, late: 1, half_day: 0, absent: 2, leave: 1 };
  const saved = { at: "2026-12-30T03:00:00Z", by: "Rekha", corrected: false };
  const card = { lessons: [{ period_id: 1, subject: "Maths", teacher: "Amit", covered_by: "Rekha" }, { period_id: 3, subject: "Hindi" }], mine: false } as unknown as ClassCard;
  const day = { counts, without: 0, may: "NO" as const };
  expect(attendanceText(card)).toBeUndefined();
  expect(attendanceText({ ...card, attendance: { ...day, saved } })).toBe("Present: 27 of 30");
  expect(attendanceText({ ...card, attendance: day })).toBe("Attendance not marked");
  expect(attendanceText({ ...card, attendance: day, closed: { title: "Diwali" } })).toBe("Diwali");
  const all = { today: TODAY, periods, classes: [card] };
  expect(["08:00", "08:40", "09:15", "10:10"].map((time) => lessonText(all, card, TODAY, time))).toEqual(["08:30 am: Maths, Rekha", "Now: Maths, Rekha", "09:30 am: Hindi", undefined]);
  expect(lessonText(all, card, "2026-12-31", "08:00")).toBeUndefined();
  // An empty name says "none" only to those who would be told
  const me = (roles: string[], ...rights: string[]) => ({ roles, rights: rights.map((permission) => ({ permission, reach: "SCHOOL" })), modules: ["ATTENDANCE"] }) as unknown as Parameters<typeof startsFromClasses>[0];
  expect([teacherText(card, me(["PRINCIPAL"], "SEE_SCHOOL")), teacherText(card, me(["DRIVER"], "SEE_ATTENDANCE"))]).toEqual(["No class teacher yet", undefined]);
  expect([me(["TEACHER"]), me(["DRIVER"]), me(["DRIVER"], "SEE_ATTENDANCE"), me(["DRIVER"], "SEE_HOMEWORK"), me(["PARENT"])].map(startsFromClasses)).toEqual([true, false, true, false, false]);
});

test("a new assignment begins with the own subject only when there is one", () => {
  const maths = { id: 4, name: "Maths" };
  expect([undefined, { subjects: [] }, { subjects: [maths] }, { subjects: [maths, { id: 5, name: "Art" }] }].map(ownSubject)).toEqual([undefined, undefined, 4, undefined]);
});
