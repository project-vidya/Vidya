import { expect, test } from "vitest";
import { PTM_CLOCK, nextBookings, slotCount } from "./ptm";

test("a form offers the quarters of the school day", () => {
  expect(PTM_CLOCK[0]).toBe("07:00");
  expect(PTM_CLOCK).toContain("10:45");
  expect(PTM_CLOCK.at(-1)).toBe("18:00");
});

test("times are counted as the server counts them", () => {
  expect(slotCount("10:00", "11:00", 10)).toBe(6);
  // The last 5 minutes are too short for one more parent
  expect(slotCount("10:00", "10:55", 10)).toBe(5);
  expect(slotCount("11:00", "10:00", 10)).toBe(0);
});

test("the to-do list names the next PTM with bookings", () => {
  const row = (id: number, on_date: string, booked: number, state: "ON" | "CANCELLED" = "ON", over = false) => ({ id, on_date, booked, state, over });
  const rows = [row(1, "2027-01-10", 4), row(2, "2027-01-05", 0), row(3, "2027-01-07", 2, "CANCELLED"), row(4, "2027-01-08", 1), row(5, "2027-01-01", 3, "ON", true)];
  expect(nextBookings("2027-01-01", rows)?.id).toBe(4);
  expect(nextBookings("2027-01-11", rows)).toBeNull();
});
