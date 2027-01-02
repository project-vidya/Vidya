import type { Schema } from "./client";

// Term exam marks: what a teacher types into a sheet, and what goes to the server

export type ExamMark = Schema["ExamMark"];
export type SheetPart = Schema["SheetPart"];
export type SheetState = Schema["SheetState"];

/** What a cell shows for a mark: the number, AB, EX, a grade, or nothing. */
export function markText(m: ExamMark | undefined): string {
  if (!m) return "";
  if (m.absent) return "AB";
  if (m.excused) return "EX";
  if (m.grade) return m.grade;
  return m.marks === undefined || m.marks === null ? "" : String(m.marks);
}

/** A typed cell as a mark: `{}` takes it away, `null` does not fit the part. AB and EX are understood in any case. */
export function markOf(typed: string, part: Pick<SheetPart, "max_marks">, grades: string[]): ExamMark | null {
  const t = typed.trim();
  if (!t) return {};
  const word = t.toUpperCase();
  if (word === "AB") return { absent: true };
  if (word === "EX") return { excused: true };
  if (part.max_marks === undefined || part.max_marks === null) return grades.includes(t) ? { grade: t } : null;
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t);
  return n <= part.max_marks ? { marks: n } : null;
}

export type Cell = { student_id: number; exam_subject_id: number };
export type Draft = Map<string, string>;
export const cellKey = (c: Cell) => `${c.student_id}:${c.exam_subject_id}`;

/** An invalid mark still needs saving, but it never counts towards a completed row. */
export function markProgress<K extends number | string>(
  draft: Map<K, string>,
  changes: { marks: unknown[]; wrong: K[] },
  rows: K[][],
) {
  const invalid = new Set(changes.wrong);
  const filled = rows.filter((row) => row.length && row.every((key) => !invalid.has(key) && draft.get(key)?.trim())).length;
  const dirty = changes.marks.length > 0 || invalid.size > 0;
  return { filled, dirty, invalid };
}

/** The cells whose text differs from what is stored, as the server takes them, and whether every one fits. */
export function changedMarks(
  draft: Draft,
  stored: Map<string, ExamMark>,
  parts: Map<number, Pick<SheetPart, "max_marks">>,
  grades: string[],
): { marks: (Cell & ExamMark)[]; wrong: string[] } {
  const marks: (Cell & ExamMark)[] = [];
  const wrong: string[] = [];
  for (const [key, typed] of draft) {
    if (typed.trim() === markText(stored.get(key))) continue;
    const [student_id, exam_subject_id] = key.split(":").map(Number) as [number, number];
    const part = parts.get(exam_subject_id);
    const mark = part ? markOf(typed, part, grades) : null;
    if (mark === null) wrong.push(key);
    else marks.push({ student_id, exam_subject_id, ...mark });
  }
  return { marks, wrong };
}

/** What may happen to a sheet next, by who looks at it. */
export function sheetSteps(state: SheetState, mayEnter: boolean, mayLock: boolean): SheetState[] {
  switch (state) {
    case "OPEN":
      return [...(mayEnter ? ["HANDED_IN" as const] : []), ...(mayLock ? ["LOCKED" as const] : [])];
    case "HANDED_IN":
      return mayLock ? ["OPEN", "LOCKED"] : [];
    case "LOCKED":
      return [];
  }
}
