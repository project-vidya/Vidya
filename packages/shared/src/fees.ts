import type { Schema } from "./client";

// The arithmetic of fees, the same as `fee_rules.rs` of the server with the same tests: the late fee on a day, how a payment
// covers the dues, and the receipt number. Money is counted in paise here, so that 0.1 + 0.2 stays exact.

export type FineType = Schema["FineType"];
export type Fine = { kind: FineType; amount: number; cap?: number | null; grace_days: number };

const paise = (rupees: number) => Math.round(rupees * 100);
const dayNumber = (day: string) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / 86_400_000;
const dayOf = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);

/** The last day on which a due is paid without a late fee: its day and the grace days. */
export const lastDay = (fine: Pick<Fine, "grace_days">, dueOn: string) => dayOf(dayNumber(dueOn) + fine.grace_days);

/** The late fee of a due when it is paid on `day`. Nothing on the last day itself. */
export function lateFee(fine: Fine, dueOn: string, day: string) {
  const late = dayNumber(day) - dayNumber(lastDay(fine, dueOn));
  if (late <= 0) return 0;
  if (fine.kind === "FLAT") return fine.amount;
  if (fine.kind !== "PER_DAY") return 0;
  const all = paise(fine.amount) * late;
  return (fine.cap == null ? all : Math.min(all, paise(fine.cap))) / 100;
}

/** How a payment covers dues, the oldest first, each in full before the next. Null when it is more than all of them. */
export function spread(dues: { id: number; owed: number }[], amount: number): [number, number][] | null {
  let left = paise(amount);
  const out: [number, number][] = [];
  for (const d of dues) {
    if (left <= 0) break;
    const owed = paise(d.owed);
    if (owed <= 0) continue;
    const take = Math.min(left, owed);
    out.push([d.id, take / 100]);
    left -= take;
  }
  return left === 0 ? out : null;
}

/** R-2026-27-0001: the year by its name, the number of at least four digits. */
export const receiptNo = (year: string, n: number) => `R-${year}-${String(n).padStart(4, "0")}`;
