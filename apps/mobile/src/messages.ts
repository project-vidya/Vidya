import type { About } from "@vidya/shared";
import type { Href } from "expo-router";
import type { Me } from "./api";
import { seesBus, seesChildLeave, seesPtm, seesFees, seesMyLeave, seesStaffLeave, seesStudentRequests, seesResults, seesTimetable, worksHere } from "./session";

/** The page a message leads to. Without one, or when this person cannot open it any more, the message itself is all there is. */
export function pageOf(me: Me, about: About | null): Href | null {
  if (about === "LEAVE_REQUEST" && seesStaffLeave(me)) return { pathname: "/my-leave", params: { view: "staff" } };
  if (about === "LEAVE_ANSWER" && seesMyLeave(me)) return { pathname: "/my-leave", params: { view: "mine" } };
  if (about === "STUDENT_LEAVE_REQUEST" && seesStudentRequests(me)) return { pathname: "/student-leave", params: { view: "staff" } };
  if (about === "STUDENT_LEAVE_ANSWER" && seesChildLeave(me)) return { pathname: "/student-leave", params: { view: "mine" } };
  if (about === "SUBSTITUTE" && seesTimetable(me)) return "/timetable";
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
