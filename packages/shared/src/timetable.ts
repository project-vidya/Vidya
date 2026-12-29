import { addDays, weekdayText } from "./attendance";
import type { Schema } from "./client";
import { clock } from "./text";

export type Period = Schema["Period"];
export type Lesson = Schema["Lesson"];
type Week = { periods: Period[]; lessons: Lesson[] };

// Weekdays are numbers here: 1 is Monday, 7 is Sunday. Times are written as 08:30, so they can be compared as they are.

const SUNDAY = "2023-12-31";
/** Monday, in the chosen language */
export const weekdayName = (weekday: number) => weekdayText(addDays(SUNDAY, weekday));
export const weekdayOf = (on: string) => new Date(`${on}T00:00:00Z`).getUTCDay() || 7;

/** 08:30 as people read it, like every other time of day */
export const timeText = (time: string) => clock(`2024-01-01T${time}:00+05:30`);

/** The end of a period belongs to the next one. */
export const isOn = (p: Period, time?: string) => !!time && p.starts_at <= time && time < p.ends_at;

/** The periods of one day with their lessons. After the last lesson a class goes home, a teacher may stay: `toEnd`. Empty for a day without lessons. */
export function dayPlan({ periods, lessons }: Week, weekday: number, toEnd = false): { period: Period; lesson?: Lesson }[] {
  const rows = periods.map((period) => ({ period, lesson: lessons.find((l) => l.weekday === weekday && l.period_id === period.id) }));
  const last = rows.findLastIndex((r) => r.lesson);
  return toEnd && last >= 0 ? rows : rows.slice(0, last + 1);
}

/** The day somebody most likely wants to see: today until the last lesson is over, then the next day with lessons. Without `time` there is no school today. */
export function dayToOpen(week: Week, today: number, time?: string): number {
  const end = dayPlan(week, today).at(-1)?.period.ends_at;
  if (time && end && time < end) return today;
  const next = Array.from({ length: 7 }, (_, i) => ((today + i) % 7) + 1);
  return next.find((d) => week.lessons.some((l) => l.weekday === d)) ?? today;
}
