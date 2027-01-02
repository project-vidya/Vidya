import { expect, test, vi } from "vitest";
import type { Me } from "./api";
import { chooseChild, messageQuery, pageOf } from "./messages";
import { aboutOf } from "@vidya/shared";

// Only the rules of who sees what are wanted from the session
vi.mock("./alerts", () => ({}));
vi.mock("./api", () => ({}));
vi.mock("./attendance", () => ({}));
vi.mock("./trip", () => ({}));
vi.mock("./ui", () => ({}));

const me = (roles: string[], permissions: string[] = [], modules = ["ATTENDANCE"]) =>
  ({ roles, modules, students: [], rights: permissions.map((permission) => ({ permission })) }) as unknown as Me;
const view = (who: Me, about: "STUDENT_LEAVE_REQUEST" | "STUDENT_LEAVE_ANSWER") => (pageOf(who, about) as { params: { view: string } } | null)?.params.view ?? null;

test("a message about the leave of a student leads only those there who can open the page", () => {
  const teacher = me(["TEACHER"], ["SEE_STUDENT_LEAVE"]);
  const parent = me(["PARENT"]);
  expect([view(teacher, "STUDENT_LEAVE_REQUEST"), view(teacher, "STUDENT_LEAVE_ANSWER")]).toEqual(["staff", null]);
  expect([view(parent, "STUDENT_LEAVE_REQUEST"), view(parent, "STUDENT_LEAVE_ANSWER")]).toEqual([null, "mine"]);
  // The module is off
  expect(view(me(["PARENT"], [], []), "STUDENT_LEAVE_ANSWER")).toBeNull();
  expect(view(me(["TEACHER"], ["SEE_STUDENT_LEAVE"], []), "STUDENT_LEAVE_REQUEST")).toBeNull();
});

test("an alert without a student ID never chooses a sibling implicitly", () => {
  const family = me(["PARENT", "TEACHER"], ["SEE_HOMEWORK"], ["ASSIGNMENTS", "ATTENDANCE", "FEE_RECORDS", "PTM"]);
  family.students = [{ id: 10 }, { id: 11 }] as Me["students"];
  for (const kind of ["fee_receipt", "ptm", "absent_corrected", "homework", "class_test", "report_card"]) {
    expect(chooseChild(family, aboutOf({ kind })), kind).toBe(true);
  }
  expect(chooseChild(family, "SUBSTITUTE")).toBe(false);
  expect(pageOf({ ...family, modules: ["TIMETABLE"] }, "SUBSTITUTE")).toEqual({ pathname: "/timetable", params: { view: "staff" } });
  expect(chooseChild({ ...family, students: family.students.slice(0, 1) }, "FEES")).toBe(false);
  expect(pageOf(family, "HOMEWORK")).toEqual({ pathname: "/homework", params: { view: "family" } });
  expect(pageOf(family, "ATTENDANCE")).toEqual({ pathname: "/attendance", params: { view: "family" } });
  expect(pageOf({ ...family, modules: [] }, "FEES")).toBeNull();
  expect(pageOf({ ...family, students: [] }, "HOMEWORK")).toBeNull();
});

test("alerts refresh their own page", () => {
  expect(["fee_receipt", "ptm", "report_card", "homework", "absent", "manual"].map((kind) => messageQuery(aboutOf({ kind }))))
    .toEqual(["fees", "ptm", "results", "homework", "attendance", "inbox"]);
});
