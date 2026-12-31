import type { Schema } from "./client";

// Results: report cards, the date sheet and class tests, for families and teachers

export type Card = Schema["Card"];
export type ClassTestRow = Schema["ClassTestRow"];
export type ComingTest = Schema["ComingTest"];

/** Where a class test stands, for its teacher. */
export type TestState = "PLANNED" | "ENTERING" | "ENTERED" | "SHARED";

export function testState(t: Pick<ClassTestRow, "shared_at" | "students" | "entered">): TestState {
  if (t.shared_at) return "SHARED";
  if (!t.entered) return "PLANNED";
  return t.entered < t.students ? "ENTERING" : "ENTERED";
}

/** A typed class test mark: `{}` takes it away, `null` does not fit. AB in any case is absent. */
export function testMarkOf(typed: string, max: number): { marks?: number; absent?: boolean } | null {
  const t = typed.trim();
  if (!t) return {};
  if (t.toUpperCase() === "AB") return { absent: true };
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t);
  return n <= max ? { marks: n } : null;
}

/** What a box shows for a stored class test mark. */
export const testMarkText = (m: { marks?: number | null; absent?: boolean }) => (m.absent ? "AB" : m.marks === undefined || m.marks === null ? "" : String(m.marks));

/** The boxes whose text differs from what is stored, as the server takes them, and those that do not fit. */
export function changedTestMarks(
  draft: Map<number, string>,
  stored: Map<number, { marks?: number | null; absent?: boolean }>,
  max: number,
): { marks: { student_id: number; marks?: number; absent?: boolean }[]; wrong: number[] } {
  const marks: { student_id: number; marks?: number; absent?: boolean }[] = [];
  const wrong: number[] = [];
  for (const [student_id, typed] of draft) {
    if (typed.trim().toUpperCase() === testMarkText(stored.get(student_id) ?? {})) continue;
    const mark = testMarkOf(typed, max);
    if (mark === null) wrong.push(student_id);
    else marks.push({ student_id, ...mark });
  }
  return { marks, wrong };
}

/** The tests the family was told of in the next days, today included: for the Today card. */
export function testsComing<T extends Pick<ComingTest, "held_on">>(coming: T[], today: string, days = 7): T[] {
  const last = new Date(`${today}T00:00:00Z`);
  last.setUTCDate(last.getUTCDate() + days - 1);
  const until = last.toISOString().slice(0, 10);
  return coming.filter((t) => t.held_on >= today && t.held_on <= until);
}

/** A number of marks as it is read: no zeros after the point. */
export const marksText = (n: number) => String(Number(n.toFixed(2)));

/** What a part of a subject shows on a report card. */
export function partText(p: Card["subjects"][number]["exams"][number]["parts"][number]): string {
  if (p.absent) return "AB";
  if (p.excused) return "EX";
  if (p.grade) return p.grade;
  return p.marks === undefined || p.marks === null ? "" : marksText(p.marks);
}

/** Marks of a subject in one exam, such as 89/100, or its grade when it has only grades. */
export function subjectExamText(e: Card["subjects"][number]["exams"][number]): string {
  if (e.marks !== undefined && e.marks !== null && e.max_marks) return `${marksText(e.marks)}/${marksText(e.max_marks)}`;
  if (e.parts.length === 1) return partText(e.parts[0]!);
  return e.grade ?? (e.parts.length ? "EX" : "");
}
