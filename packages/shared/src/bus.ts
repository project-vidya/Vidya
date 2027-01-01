/** Stops and who got on. The same rule as `apps/api/src/bus_stops.rs`. */

export type BusPlace = { lat: number; lng: number };

/** Nearer than this, the bus is near a stop, and the parents who asked hear it. */
export const NEAR_METRES = 1000;

/** How far apart two places are, in metres, on a round earth. Good enough within a town. */
export function metresApart(a: BusPlace, b: BusPlace): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const isNear = (bus: BusPlace, stop: BusPlace) => metresApart(bus, stop) <= NEAR_METRES;

/** What the driver tapped for a child. Empty: not on the bus yet. */
export type Boarding = "ON" | "NOT_COMING" | null;

/** One tap more: Not on yet, On the bus, Not coming, and round again. */
export const nextBoarding = (now: Boarding | undefined): Boarding => (now === "ON" ? "NOT_COMING" : now === "NOT_COMING" ? null : "ON");

/** The stops in the order of their times, each with its children, then those without a stop. */
export function byStop<S extends { id: number; due_at: string }, C extends { stop_id?: number | null }>(stops: S[], children: C[]) {
  const sorted = [...stops].sort((a, b) => a.due_at.localeCompare(b.due_at) || a.id - b.id);
  const at = sorted.map((stop) => ({ stop, children: children.filter((c) => c.stop_id === stop.id) }));
  const known = new Set(stops.map((s) => s.id));
  return { at, without: children.filter((c) => c.stop_id == null || !known.has(c.stop_id)) };
}

/** A typed latitude or longitude: a number in its range, never both zero. */
export function placeOf(lat: string, lng: string): BusPlace | null {
  const [a, b] = [Number(lat.trim().replace(",", ".")), Number(lng.trim().replace(",", "."))];
  if (!lat.trim() || !lng.trim() || !Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (Math.abs(a) > 90 || Math.abs(b) > 180 || (a === 0 && b === 0)) return null;
  return { lat: a, lng: b };
}
