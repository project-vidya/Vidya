import type { Schema } from "./client";

// Parent-teacher meetings (docs/PTM.md): what the panel and the app work out the same way.

type Row = Pick<Schema["PtmRow"], "id" | "on_date" | "state" | "over" | "booked">;

/** The minutes for each parent that a form offers. The server takes 5 to 60. */
export const SLOT_MINUTES = [5, 10, 15, 20, 30] as const;

/** The times a form offers for the start and the end of a PTM: every quarter of an hour from 7:00 to 18:00. */
export const PTM_CLOCK: string[] = Array.from({ length: 45 }, (_, i) => {
  const minutes = 7 * 60 + i * 15;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
});

const minutesOf = (clock: string) => {
  const [h, m] = clock.split(":").map(Number);
  return h! * 60 + m!;
};

/** How many parents can book a time, as the server counts: a last time that would end after the PTM is left out. */
export function slotCount(from: string, to: string, minutes: number): number {
  const length = minutesOf(to) - minutesOf(from);
  return length > 0 && minutes > 0 ? Math.floor(length / minutes) : 0;
}

/** For the to-do list of the office: the next PTM, today or later, that is still on and has times booked. */
export function nextBookings<R extends Row>(today: string, rows: R[]): R | null {
  const coming = rows.filter((r) => r.state === "ON" && !r.over && r.on_date >= today && r.booked > 0);
  coming.sort((a, b) => a.on_date.localeCompare(b.on_date) || a.id - b.id);
  return coming[0] ?? null;
}
