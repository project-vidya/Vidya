import { expect, test, vi } from "vitest";
import type { Me } from "./api";
import { pageOf } from "./messages";

// Only the rules of who sees what are wanted from the session
vi.mock("./alerts", () => ({}));
vi.mock("./api", () => ({}));
vi.mock("./attendance", () => ({}));
vi.mock("./trip", () => ({}));
vi.mock("./ui", () => ({}));

const me = (roles: string[], permissions: string[] = [], modules = ["ATTENDANCE"]) =>
  ({ roles, modules, rights: permissions.map((permission) => ({ permission })) }) as unknown as Me;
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
