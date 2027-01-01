import { expect, test } from "vitest";
import { lastDay, lateFee, receiptNo, spread } from "./fees";

// The same cases as `fee_rules.rs`
test("the late fee begins after the last day and the grace days", () => {
  const due = "2026-04-10";
  const flat = (amount: number, grace_days: number) => ({ kind: "FLAT" as const, amount, grace_days });
  expect(lateFee(flat(200, 0), due, "2026-04-10")).toBe(0);
  expect(lateFee(flat(200, 0), due, "2026-04-11")).toBe(200);
  expect(lateFee(flat(200, 0), due, "2026-06-30")).toBe(200);
  expect(lateFee(flat(200, 5), due, "2026-04-15")).toBe(0);
  expect(lateFee(flat(200, 5), due, "2026-04-16")).toBe(200);
  const perDay = { kind: "PER_DAY" as const, amount: 10, cap: 100, grace_days: 2 };
  expect(lateFee(perDay, due, "2026-04-13")).toBe(10);
  expect(lateFee(perDay, due, "2026-04-17")).toBe(50);
  expect(lateFee(perDay, due, "2026-05-30")).toBe(100);
  expect(lateFee({ kind: "NONE", amount: 0, grace_days: 0 }, due, "2027-01-01")).toBe(0);
  expect(lastDay({ grace_days: 5 }, "2026-02-26")).toBe("2026-03-03");
});

test("a payment covers the oldest due first", () => {
  const dues = [
    { id: 1, owed: 1200 },
    { id: 2, owed: 0 },
    { id: 3, owed: 1000 },
  ];
  expect(spread(dues, 1500)).toEqual([
    [1, 1200],
    [3, 300],
  ]);
  expect(spread(dues, 1200)).toEqual([[1, 1200]]);
  expect(spread(dues, 2200)).toEqual([
    [1, 1200],
    [3, 1000],
  ]);
  expect(spread(dues, 2200.01)).toBeNull();
  // What a browser makes of 0.1 + 0.2
  expect(spread([{ id: 1, owed: 0.3 }], 0.1 + 0.2)).toEqual([[1, 0.3]]);
});

test("receipt numbers have four digits at least", () => {
  expect(receiptNo("2026-27", 1)).toBe("R-2026-27-0001");
  expect(receiptNo("2026-27", 12345)).toBe("R-2026-27-12345");
});

test("a due names its months", async () => {
  const { periodMonths } = await import("./fees");
  expect(periodMonths("MONTHLY", "2026-04-01")).toEqual(["2026-04"]);
  expect(periodMonths("QUARTERLY", "2026-10-01")).toEqual(["2026-10", "2026-12"]);
  expect(periodMonths("HALF_YEARLY", "2026-10-01")).toEqual(["2026-10", "2027-03"]);
  expect(periodMonths("YEARLY", "2026-04-01")).toBeNull();
});
