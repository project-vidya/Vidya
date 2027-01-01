import attendance from "./attendance.webp";
import bus from "./bus.webp";
import calendar from "./calendar.webp";
import call from "./call.webp";
import complaints from "./complaints.webp";
import fees from "./fees.webp";
import homework from "./homework.webp";
import leave from "./leave.webp";
import meetings from "./meetings.webp";
import myDays from "./myDays.webp";
import myLeave from "./myLeave.webp";
import notices from "./notices.webp";
import parents from "./parents.webp";
import password from "./password.webp";
import payslips from "./payslips.webp";
import results from "./results.webp";
import send from "./send.webp";
import staff from "./staff.webp";
import students from "./students.webp";
import teachers from "./teachers.webp";
import timetable from "./timetable.webp";

/** Pictures for the cards on the home screen. Our own drawings: `art/icons` has them as SVG, these are 132 px wide. */
export const icons = {
  attendance,
  bus,
  calendar,
  call,
  /** The drawing of results until one of its own is drawn */
  certificates: results,
  complaints,
  fees,
  homework,
  leave,
  meetings,
  myDays,
  myLeave,
  notices,
  parents,
  password,
  payslips,
  results,
  send,
  staff,
  students,
  /** The drawing of homework until one of its own is drawn */
  syllabus: homework,
  teachers,
  timetable,
};
