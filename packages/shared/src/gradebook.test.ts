import { expect, test } from "vitest";
import { changedMarks, markOf, markText, sheetSteps } from "./gradebook";

const marked = { max_marks: 80 };
const graded = { max_marks: null };

test("a typed cell becomes marks, absent, excused, a grade, or nothing", () => {
  expect(markOf("45.5", marked, [])).toEqual({ marks: 45.5 });
  expect(markOf(" ab ", marked, [])).toEqual({ absent: true });
  expect(markOf("Ex", graded, ["A"])).toEqual({ excused: true });
  expect(markOf("A", graded, ["A", "B"])).toEqual({ grade: "A" });
  expect(markOf("", marked, [])).toEqual({});
  // Above the highest, three places, a grade where marks go, or one not in the scale
  for (const [typed, part] of [["81", marked], ["4.555", marked], ["A", marked], ["C", graded], ["-1", marked]] as const) {
    expect(markOf(typed, part, ["A", "B"])).toBeNull();
  }
});

test("a mark shows as it is typed", () => {
  expect([{ marks: 0 }, { absent: true }, { excused: true }, { grade: "B1" }, {}, undefined].map(markText)).toEqual(["0", "AB", "EX", "B1", "", ""]);
});

test("only what changed is sent, and what does not fit is named", () => {
  const stored = new Map([["1:10", { marks: 40 }], ["2:10", { absent: true }]]);
  const draft = new Map([["1:10", "40"], ["2:10", ""], ["3:10", "90"], ["3:11", "B"]]);
  const parts = new Map([[10, marked], [11, graded]]);
  expect(changedMarks(draft, stored, parts, ["A", "B"])).toEqual({
    marks: [{ student_id: 2, exam_subject_id: 10 }, { student_id: 3, exam_subject_id: 11, grade: "B" }],
    wrong: ["3:10"],
  });
});

test("a sheet goes from open to handed in to locked", () => {
  expect(sheetSteps("OPEN", true, false)).toEqual(["HANDED_IN"]);
  expect(sheetSteps("OPEN", false, true)).toEqual(["LOCKED"]);
  expect(sheetSteps("HANDED_IN", true, false)).toEqual([]);
  expect(sheetSteps("HANDED_IN", false, true)).toEqual(["OPEN", "LOCKED"]);
  expect(sheetSteps("LOCKED", true, true)).toEqual([]);
});
