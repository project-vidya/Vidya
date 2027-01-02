import type { About } from "@vidya/shared";
import type { Href } from "expo-router";
import type { Me } from "./api";
import { seesAttendance, seesBus, seesChildLeave, seesPtm, seesFees, seesHomework, seesMyLeave, seesStaffLeave, seesStudentRequests, seesResults, seesTimetable, worksHere } from "./session";

// These messages have no student ID. Never assume the child last selected is the intended one.
export function chooseChild(me: Me, about: About | null) {
  return me.students.length > 1 && (about === "FEES" || about === "PTM" || about === "HOMEWORK" ||
    about === "ATTENDANCE" || about === "REPORT_CARD" || about === "CLASS_TEST");
}

const queries: Record<About, string> = {
  ATTENDANCE: "attendance", HOMEWORK: "homework", FEES: "fees", PTM: "ptm", CLASS_TEST: "results", REPORT_CARD: "results",
  LEAVE_REQUEST: "leave", LEAVE_ANSWER: "leave", STUDENT_LEAVE_REQUEST: "studentLeave", STUDENT_LEAVE_ANSWER: "studentLeave",
  SUBSTITUTE: "timetable", BUS: "bus", PAYSLIP: "payslips", REQUEST_ANSWER: "requests", CERTIFICATE: "certificates",
};
export const messageQuery = (about: About | null) => (about && queries[about]) || "inbox";

/** The page a message leads to. Without one, or when this person cannot open it any more, the message itself is all there is. */
export function pageOf(me: Me, about: About | null): Href | null {
  if (about === "HOMEWORK" && me.students.length && seesHomework(me)) return { pathname: "/homework", params: { view: "family" } };
  if (about === "ATTENDANCE" && me.students.length && seesAttendance(me)) return { pathname: "/attendance", params: { view: "family" } };
  if (about === "LEAVE_REQUEST" && seesStaffLeave(me)) return { pathname: "/my-leave", params: { view: "staff" } };
  if (about === "LEAVE_ANSWER" && seesMyLeave(me)) return { pathname: "/my-leave", params: { view: "mine" } };
  if (about === "STUDENT_LEAVE_REQUEST" && seesStudentRequests(me)) return { pathname: "/student-leave", params: { view: "staff" } };
  if (about === "STUDENT_LEAVE_ANSWER" && seesChildLeave(me)) return { pathname: "/student-leave", params: { view: "mine" } };
  if (about === "SUBSTITUTE" && seesTimetable(me)) return { pathname: "/timetable", params: { view: "staff" } };
  if (about === "BUS" && seesBus(me)) return "/bus";
  if (about === "REQUEST_ANSWER" && me.roles.includes("PARENT")) return { pathname: "/requests", params: { view: "mine" } };
  if (about === "CERTIFICATE" && me.roles.includes("PARENT")) return "/certificates";
  if (about === "PTM" && seesPtm(me)) return "/ptm";
  if ((about === "REPORT_CARD" || about === "CLASS_TEST") && seesResults(me)) return { pathname: "/report-card", params: { tab: about === "CLASS_TEST" ? "tests" : "card" } };
  if (about === "FEES" && seesFees(me)) return "/fees";
  // Also while the part is off: what was paid before stays there
  if (about === "PAYSLIP" && worksHere(me)) return "/payslips";
  return null;
}
