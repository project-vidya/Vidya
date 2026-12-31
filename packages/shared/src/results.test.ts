import { expect, test } from "vitest";
import { changedTestMarks, subjectExamText, testMarkOf, testState, testsComing } from "./results";

test("a class test goes from planned to shared", () => {
  expect(testState({ shared_at: null, students: 3, entered: 0 })).toBe("PLANNED");
  expect(testState({ shared_at: null, students: 3, entered: 2 })).toBe("ENTERING");
  expect(testState({ shared_at: null, students: 3, entered: 3 })).toBe("ENTERED");
  expect(testState({ shared_at: "2027-01-05T10:00:00Z", students: 3, entered: 3 })).toBe("SHARED");
});

test("a class test mark is a number up to the highest, or AB", () => {
  expect(testMarkOf(" 16 ", 20)).toEqual({ marks: 16 });
  expect(testMarkOf("16.5", 20)).toEqual({ marks: 16.5 });
  expect(testMarkOf("ab", 20)).toEqual({ absent: true });
  expect(testMarkOf("", 20)).toEqual({});
  expect(testMarkOf("21", 20)).toBeNull();
  expect(testMarkOf("-1", 20)).toBeNull();
  expect(testMarkOf("1.234", 20)).toBeNull();
});

test("only what was changed is sent", () => {
  const stored = new Map([[1, { marks: 16 }], [2, { absent: true }]]);
  const draft = new Map([[1, "16"], [2, "ab"], [3, "12"], [4, "30"], [5, ""]]);
  expect(changedTestMarks(draft, stored, 20)).toEqual({ marks: [{ student_id: 3, marks: 12 }], wrong: [4] });
  expect(changedTestMarks(new Map([[1, ""]]), stored, 20).marks).toEqual([{ student_id: 1 }]);
});

test("tests coming are those of the next seven days", () => {
  const all = [{ held_on: "2027-01-04" }, { held_on: "2027-01-05" }, { held_on: "2027-01-11" }, { held_on: "2027-01-12" }];
  expect(testsComing(all, "2027-01-05")).toEqual([{ held_on: "2027-01-05" }, { held_on: "2027-01-11" }]);
});

test("a subject reads as marks of the highest, or its grade", () => {
  const part = { part: "", absent: false, excused: false };
  expect(subjectExamText({ parts: [{ ...part, marks: 89, max_marks: 100 }], marks: 89, max_marks: 100 })).toBe("89/100");
  expect(subjectExamText({ parts: [{ ...part, grade: "A" }], grade: "A" })).toBe("A");
  expect(subjectExamText({ parts: [{ ...part, excused: true, max_marks: 100 }] })).toBe("EX");
  expect(subjectExamText({ parts: [] })).toBe("");
});
