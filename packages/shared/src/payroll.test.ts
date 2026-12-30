import { expect, test } from "vitest";
import { bankNeeds, extraMonths, monthsBetween, nextOpenMonth, onTop, partsLeft, rupees, rupeesMore, runStage, taxYear } from "./payroll";

test("money has Indian groups, and paise only when there are some", () => {
  expect(rupees(18000)).toBe("₹18,000");
  expect(rupees(120000)).toBe("₹1,20,000");
  expect(rupees(12345678)).toBe("₹1,23,45,678");
  expect(rupees(0)).toBe("₹0");
  expect(rupees(118.5)).toBe("₹118.50");
  expect(rupees(0.05)).toBe("₹0.05");
  // What a browser makes of 118.50 + 0.10 + 0.40
  expect(rupees(119.00000000000001)).toBe("₹119");
  expect(rupees(-1200)).toBe("−₹1,200");
  expect(rupees(-0.001)).toBe("₹0");
});

test("what changed has a sign, and no change has no words", () => {
  expect(rupeesMore(20500, 20000)).toBe("+₹500");
  expect(rupeesMore(18800, 20000)).toBe("−₹1,200");
  expect(rupeesMore(20000, 20000)).toBe("");
  expect(rupeesMore(0.3, 0.1 + 0.2)).toBe("");
});

test("a month is paid when everybody is", () => {
  expect(runStage({ status: "OPEN" })).toBe("OPEN");
  expect(runStage({ status: "CHECKED", people: 3, paid: 0 })).toBe("CHECKED");
  expect(runStage({ status: "APPROVED", people: 3, paid: 2 })).toBe("APPROVED");
  expect(runStage({ status: "APPROVED", people: 3, paid: 3 })).toBe("PAID");
  expect(runStage({ status: "APPROVED", people: 0, paid: 0 })).toBe("APPROVED");
});

test("the bank needs what goes out, not what was paid before or stays", () => {
  const employer = { pf: 734, pension: 1666, insurance: 100, admin: 500, esi: 0, welfare: 68 };
  const cuts = [{ kind: "PF", amount: 2400 }, { kind: "ADVANCE", amount: 1000 }, { kind: "OTHER_CUT", amount: 200 }, { kind: "WELFARE", amount: 34 }] as const;
  const { sum, parts } = bankNeeds({ net: 16366, cuts: [...cuts], employer });
  expect(parts).toEqual([["STAFF", 16366], ["PF", 5400], ["WELFARE", 102]]);
  expect(sum).toBe(21868);
  expect(onTop(employer)).toBe(3068);
  // Gross and what is on top, without the advance and the other cut
  expect(sum).toBe(20000 + 3068 - 1000 - 200);
  const nothing = { pf: 0, pension: 0, insurance: 0, admin: 0, esi: 0, welfare: 0 };
  expect(bankNeeds({ net: 0, cuts: [], employer: nothing })).toEqual({ sum: 0, parts: [["STAFF", 0]] });
});

test("the tax year begins in April", () => {
  expect(taxYear("2026-12")).toBe("2026-04-01");
  expect(taxYear("2027-03-31")).toBe("2026-04-01");
  expect(taxYear("2027-04-01")).toBe("2027-04-01");
});

test("a new salary begins after what is paid", () => {
  expect(nextOpenMonth("2026-12")).toBe("2026-12");
  expect(nextOpenMonth("2026-12", "2026-11")).toBe("2026-12");
  expect(nextOpenMonth("2026-12", "2026-12")).toBe("2027-01");
  expect(monthsBetween("2026-11", "2027-02")).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
  expect(monthsBetween("2027-01", "2026-12")).toEqual([]);
});

test("a bonus begins with a month that is open", () => {
  expect(extraMonths("2026-12", "2026-11")).toEqual({ first: "2026-11", month: "2026-12", last: "2027-12" });
  // This month is approved
  expect(extraMonths("2026-12", "2027-01")).toEqual({ first: "2027-01", month: "2027-01", last: "2028-01" });
  // Leaves: with the settlement, over or ahead
  expect(extraMonths("2026-12", "2026-11", "2026-11-30")).toEqual({ first: "2026-11", month: "2026-11", last: "2026-11" });
  expect(extraMonths("2026-12", "2026-12", "2027-02-10")).toEqual({ first: "2026-12", month: "2026-12", last: "2027-02" });
});

test("an advance is paid back in so many months", () => {
  expect(partsLeft(6000, 2000)).toBe(3);
  expect(partsLeft(6500, 2000)).toBe(4);
  expect(partsLeft(0, 2000)).toBe(0);
  expect(partsLeft(0.3, 0.1)).toBe(3);
});
