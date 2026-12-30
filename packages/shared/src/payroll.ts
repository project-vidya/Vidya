import { addMonths } from "./attendance";
import type { Schema } from "./client";

const whole = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const withPaise = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Sums of the server are exact, those of a browser are not: 0.1 + 0.2 */
const inPaise = (amount: number) => Math.round(Math.abs(amount) * 100);

/** ₹1,20,000. Paise only when there are some: ₹118.50 */
export function rupees(amount: number) {
  const paise = inPaise(amount);
  return `${amount < 0 && paise ? "−" : ""}₹${(paise % 100 ? withPaise : whole).format(paise / 100)}`;
}

/** What is more or less than before: +₹500 or −₹1,200. Nothing when it is the same. */
export function rupeesMore(now: number, before: number) {
  const more = now - before;
  if (!inPaise(more)) return "";
  return more > 0 ? `+${rupees(more)}` : rupees(more);
}

// ---- Where a month stands

/** PAID: everybody is marked as paid */
export type RunStage = Schema["RunStatus"] | "PAID";
export const runStage = (x: { status: Schema["RunStatus"]; people?: number | null; paid?: number | null }): RunStage =>
  x.status === "APPROVED" && !!x.people && (x.paid ?? 0) >= x.people ? "PAID" : x.status;

/** Who gets the money that a school pays for a month */
export type PaidTo = "STAFF" | "PF" | "ESI" | "INCOME_TAX" | "PROFESSIONAL_TAX" | "WELFARE";
/** The money that has to be in the bank, and where it goes. An advance that is cut was paid out before, and a cut for something else stays with the school. */
export function bankNeeds({ net, cuts, employer: e }: Pick<Schema["RunTotals"], "net" | "cuts" | "employer">) {
  const cut = (kind: Schema["CutKind"]) => cuts.find((x) => x.kind === kind)?.amount ?? 0;
  const all: [PaidTo, number][] = [
    ["STAFF", net],
    ["PF", cut("PF") + e.pf + e.pension + e.insurance + e.admin],
    ["ESI", cut("ESI") + e.esi],
    ["INCOME_TAX", cut("INCOME_TAX")],
    ["PROFESSIONAL_TAX", cut("PROFESSIONAL_TAX")],
    ["WELFARE", cut("WELFARE") + e.welfare],
  ];
  return { sum: all.reduce((sum, [, amount]) => sum + amount, 0), parts: all.filter(([to, amount]) => to === "STAFF" || inPaise(amount) > 0) };
}

/** What the school pays on top of the salaries */
export const onTop = (e: Schema["EmployerShare"]) => e.pf + e.pension + e.insurance + e.admin + e.esi + e.welfare;

// ---- Months

/** The 1st of April with which the tax year of this day or month begins */
export function taxYear(on: string) {
  const [year, month] = on.split("-").map(Number) as [number, number];
  return `${month < 4 ? year - 1 : year}-04-01`;
}

/** The first month in which a new salary can begin: this one, or the one after the last month that is approved */
export const nextOpenMonth = (thisMonth: string, paidUntil?: string | null) =>
  paidUntil && paidUntil >= thisMonth ? addMonths(paidUntil, 1) : thisMonth;

/** For which months a bonus or a cut can be typed in, and with which one the form begins: this month when it is open. `openFrom` is what the server says. Whoever leaves gets it with the settlement, so none comes after the month of the last day. */
export function extraMonths(thisMonth: string, openFrom: string, lastDay?: string | null) {
  const leaves = lastDay?.slice(0, 7);
  const now = openFrom > thisMonth ? openFrom : thisMonth;
  const month = leaves && leaves < now ? leaves : now;
  return { first: openFrom, month, last: leaves ?? addMonths(month, 12) };
}

/** All months from one to another, both included */
export function monthsBetween(first: string, last: string) {
  const all: string[] = [];
  for (let month = first; month <= last; month = addMonths(month, 1)) all.push(month);
  return all;
}

/** In how many months an advance is paid back when nothing comes between */
export const partsLeft = (left: number, monthly: number) => (monthly > 0 ? Math.ceil(inPaise(left) / inPaise(monthly)) : 0);
