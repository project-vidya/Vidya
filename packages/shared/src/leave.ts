import type { Schema } from "./client";
import { addDays, dayText } from "./attendance";

// Leave of the staff, and who takes the lessons of a teacher who is away

export type LeaveBalance = Schema["LeaveBalance"];
export type LeaveStatus = Schema["LeaveStatus"];
export type Half = Schema["Half"];
type Leave = Schema["LeaveShown"];
type Asked = Schema["AskLeave"];

/** 05/01/2027, or 05/01/2027 - 07/01/2027 */
export const leaveDates = (l: Pick<Leave, "from_date" | "to_date">) => (l.from_date === l.to_date ? dayText(l.from_date) : `${dayText(l.from_date)} - ${dayText(l.to_date)}`);

/**
 * What somebody has of one kind before and after a leave that waits for an answer. What else they have asked for is left out, as the
 * server does it. `null`: this kind has no limit.
 */
export function aroundLeave(balance: LeaveBalance[], l: Pick<Leave, "type_id" | "days">) {
  const b = balance.find((x) => x.type_id === l.type_id);
  if (b?.has == null) return null;
  const before = b.has - b.used;
  return { before, after: before - l.days, others: Math.max(0, b.waiting - l.days) };
}

/** The school year of a day, when the school has one. A leave lies in one of them, and has the days that are left in it. */
export const yearWith = <Y extends Pick<Schema["LeaveYear"], "starts_on" | "ends_on">>(years: Y[], on: string) => years.find((y) => y.starts_on <= on && on <= y.ends_on);

/** Whether this request is there already: then only the answer to the first try was lost. */
export const isAsked = (leaves: Leave[], a: Asked) =>
  leaves.some((l) => l.status === "PENDING" && l.type_id === a.type_id && l.from_date === a.from_date && l.to_date === a.to_date && (l.half ?? null) === (a.half ?? null));

/** Days of leave that follow each other as one, oldest first. Half a day stands alone. */
export function leaveRuns(days: Schema["MyLeaveDay"][]) {
  const runs: { on: string; to: string; half: Half | null }[] = [];
  for (const { on, half = null } of days) {
    const last = runs.at(-1);
    if (last && !half && !last.half && addDays(last.to, 1) === on) last.to = on;
    else runs.push({ on, to: on, half });
  }
  return runs;
}

// ---- Leave of a student

type AskedForChild = Schema["AskStudentLeave"];
/** A request keeps its ID as long as it says the same as the one sent before, so that a second try after a lost answer counts once. */
export function withClientId(last: AskedForChild | undefined, body: Omit<AskedForChild, "client_id">, make: () => string): AskedForChild {
  const same = last && (["student_id", "from_date", "to_date", "reason"] as const).every((k) => last[k] === body[k]);
  return { ...body, client_id: same ? last.client_id : make() };
}

// ---- Who is away

export type AwayDay = Partial<Record<Half, "APPROVED" | "PENDING">>;
type AwayLeave = Pick<Schema["StaffLeaveRow"], "id" | "user_id" | "name" | "status" | "from_date" | "to_date" | "half">;
/** One line for each person, by name, with each day from `from` to `to` on which they are away or have asked for it. `closed`: days without school, on which nobody has to be there. */
export function whoIsAway<L extends AwayLeave>(leaves: L[], from: string, to: string, closed: ReadonlySet<string>) {
  const people = new Map<number, { user_id: number; name: string; leaves: L[]; days: Record<string, AwayDay> }>();
  for (const l of leaves) {
    if (l.status !== "APPROVED" && l.status !== "PENDING") continue;
    const p = people.get(l.user_id) ?? { user_id: l.user_id, name: l.name, leaves: [], days: {} };
    people.set(l.user_id, p);
    p.leaves.push(l);
    const last = l.to_date < to ? l.to_date : to;
    for (let on = l.from_date > from ? l.from_date : from; on <= last; on = addDays(on, 1)) {
      if (closed.has(on)) continue;
      const day = (p.days[on] ??= {});
      for (const half of l.half ? [l.half] : (["FIRST", "SECOND"] as const)) day[half] = l.status;
    }
  }
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// ---- Substitutes

type ToCover = Schema["LessonToCover"];
/** The lessons of each teacher who is away, in the order of the first one. */
export function byAbsent<L extends Pick<ToCover, "absent" | "covered_by">>(lessons: L[]) {
  type Of = { teacher: ToCover["absent"]; lessons: L[]; covered: number };
  const all = new Map<number, Of>();
  for (const l of lessons) {
    const of: Of = all.get(l.absent.user_id) ?? { teacher: l.absent, lessons: [], covered: 0 };
    all.set(l.absent.user_id, of);
    of.lessons.push(l);
    if (l.covered_by) of.covered++;
  }
  return [...all.values()];
}

// ---- Messages

/** What a message is about, where the app has a page for it: leave of others for who decides, the answer to the own one, a lesson to take for somebody, the own payslip, and the same two for the leave of a student. */
export type About = "LEAVE_REQUEST" | "LEAVE_ANSWER" | "SUBSTITUTE" | "PAYSLIP" | "STUDENT_LEAVE_REQUEST" | "STUDENT_LEAVE_ANSWER" | "REPORT_CARD" | "CLASS_TEST" | "BUS" | "FEES" | "REQUEST_ANSWER" | "CERTIFICATE" | "PTM" | "HOMEWORK" | "ATTENDANCE";
/** By the kind that the server gives them. Every other kind leads nowhere. */
const ABOUT: Record<string, About | undefined> = { report_card: "REPORT_CARD", class_test: "CLASS_TEST", class_test_result: "CLASS_TEST", leave_request: "LEAVE_REQUEST", leave_taken_back: "LEAVE_REQUEST", leave_answer: "LEAVE_ANSWER", substitute: "SUBSTITUTE", payslip: "PAYSLIP",
  fee_receipt: "FEES", fee_receipt_cancelled: "FEES", fee_reminder: "FEES",
  homework: "HOMEWORK", absent: "ATTENDANCE", absent_corrected: "ATTENDANCE",
  student_leave_request: "STUDENT_LEAVE_REQUEST", student_leave_taken_back: "STUDENT_LEAVE_REQUEST", student_leave_answer: "STUDENT_LEAVE_ANSWER",
  bus_on: "BUS", bus_near: "BUS", request_answer: "REQUEST_ANSWER", certificate_ready: "CERTIFICATE", certificate_refused: "CERTIFICATE", ptm: "PTM" };
export const aboutOf = (m: Pick<Schema["InboxRow"], "kind">): About | null => ABOUT[m.kind] ?? null;
