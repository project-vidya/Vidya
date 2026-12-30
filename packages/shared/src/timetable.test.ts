import i18n from "i18next";
import { expect, test } from "vitest";
import { dayPlan, dayToOpen, isOn, nextOn, timeText, weekdayName, weekdayOf, withCovering, type Lesson, type Period } from "./timetable";

const period = (id: number, starts_at: string, ends_at: string, is_break = false): Period => ({ id, name: `Period ${id}`, starts_at, ends_at, is_break });
const lesson = (weekday: number, period_id: number): Lesson =>
  ({ weekday, period_id, section_id: 1, class_name: "5", section_name: "A", subject_id: 1, subject: "Maths" });
const periods = [period(1, "08:30", "09:10"), period(2, "09:10", "09:30", true), period(3, "09:30", "10:10"), period(4, "10:10", "10:50")];
/** Monday, Tuesday and Friday */
const week = { periods, lessons: [lesson(1, 1), lesson(1, 4), lesson(2, 3), lesson(5, 1)] };

test("a weekday has its name in the chosen language", async () => {
  await i18n.init({ lng: "hi" });
  expect([weekdayName(1), weekdayName(7)]).toEqual(["सोमवार", "रविवार"]);
  await i18n.changeLanguage("en");
  expect([weekdayName(1), weekdayName(7)]).toEqual(["Monday", "Sunday"]);
  // A Sunday, and the Monday after it
  expect([weekdayOf("2026-12-27"), weekdayOf("2026-12-28")]).toEqual([7, 1]);
});

test("a time is read as in India, wherever the phone is", () => {
  expect([timeText("08:30"), timeText("13:05")]).toEqual(["08:30 am", "01:05 pm"]);
});

test("one period is on at a time, and none without school", () => {
  const on = (time?: string) => periods.filter((p) => isOn(p, time)).map((p) => p.id);
  expect([on("08:29"), on("08:30"), on("09:10"), on("10:49"), on("10:50"), on()]).toEqual([[], [1], [2], [4], [], []]);
});

test("a class goes home after its last lesson, a teacher sees the free periods too", () => {
  const plan = (day: number, toEnd?: boolean) => dayPlan(week, day, toEnd).map((r) => (r.lesson ? r.period.id : -r.period.id));
  expect(plan(1)).toEqual([1, -2, -3, 4]);
  expect(plan(2)).toEqual([-1, -2, 3]);
  expect(plan(2, true)).toEqual([-1, -2, 3, -4]);
  expect([plan(3), plan(3, true)]).toEqual([[], []]);
});

test("opens on today, or on the next day with lessons", () => {
  expect([dayToOpen(week, 1, "06:00"), dayToOpen(week, 1, "10:49")]).toEqual([1, 1]);
  // The last lesson is over, there is none, there is no school
  expect([dayToOpen(week, 1, "10:50"), dayToOpen(week, 3, "08:00"), dayToOpen(week, 1)]).toEqual([2, 5, 2]);
  // Over the weekend, and a week with one day only
  expect(dayToOpen(week, 5, "12:00")).toBe(1);
  expect(dayToOpen({ periods, lessons: [lesson(4, 1)] }, 4, "12:00")).toBe(4);
  expect(dayToOpen({ periods, lessons: [] }, 4, "12:00")).toBe(4);
});

test("a lesson taken for somebody stands on its next day, also when the own week has none there", () => {
  const { weekday: _, ...place } = lesson(1, 3);
  const covering = [{ ...place, on: "2026-12-30", teacher: "Meena" }, { ...place, on: "2026-12-27", teacher: "Over" }];
  // 28 December 2026 is a Monday
  const own = withCovering({ ...week, covering, days: [1, 2, 5] }, "2026-12-28");
  expect(own.days).toEqual([1, 2, 3, 5]);
  expect(dayPlan(own, 3).map((r) => r.lesson?.instead_of)).toEqual([undefined, undefined, "Meena"]);
  expect(dayPlan(own, 7)).toEqual([]);
  expect(dayToOpen(own, 2, "11:00")).toBe(3);
  expect([nextOn(1, "2026-12-28"), nextOn(3, "2026-12-28"), nextOn(7, "2026-12-28")]).toEqual(["2026-12-28", "2026-12-30", "2027-01-03"]);
});
