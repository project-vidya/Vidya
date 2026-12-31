import { expect, test } from "vitest";
import { byStop, isNear, metresApart, nextBoarding, placeOf } from "./bus";
import { aboutOf } from "./leave";

test("near is within about one km, the same cases as bus_stops.rs", () => {
  // Hisar: two places on the same street, then across town
  const stop = { lat: 29.1492, lng: 75.7217 };
  expect(metresApart(stop, stop)).toBeLessThan(0.01);
  expect(Math.abs(metresApart(stop, { lat: 29.1582, lng: 75.7217 }) - 1000.8)).toBeLessThan(2);
  expect(isNear(stop, { lat: 29.157, lng: 75.7217 })).toBe(true);
  expect(isNear(stop, { lat: 29.159, lng: 75.7217 })).toBe(false);
  expect(isNear(stop, { lat: 29.17, lng: 75.75 })).toBe(false);
  // At this latitude a degree east is shorter than one north
  expect(isNear(stop, { lat: 29.1492, lng: 75.73 })).toBe(true);
  expect(isNear(stop, { lat: 29.1492, lng: 75.733 })).toBe(false);
});

test("a tap goes round: not on yet, on the bus, not coming", () => {
  expect(nextBoarding(null)).toBe("ON");
  expect(nextBoarding(undefined)).toBe("ON");
  expect(nextBoarding("ON")).toBe("NOT_COMING");
  expect(nextBoarding("NOT_COMING")).toBe(null);
});

test("children stand at their stop in the order of the times, the rest after", () => {
  const stops = [{ id: 2, due_at: "07:20" }, { id: 1, due_at: "07:05" }];
  const kids = [{ n: "a", stop_id: 2 }, { n: "b", stop_id: null }, { n: "c", stop_id: 1 }, { n: "d", stop_id: 9 }];
  const { at, without } = byStop(stops, kids);
  expect(at.map((x) => [x.stop.id, x.children.map((c) => c.n)])).toEqual([[1, ["c"]], [2, ["a"]]]);
  expect(without.map((c) => c.n)).toEqual(["b", "d"]);
});

test("a typed place must be a real one", () => {
  expect(placeOf("29.1492", "75.7217")).toEqual({ lat: 29.1492, lng: 75.7217 });
  expect(placeOf(" 29,1492", "75,7217 ")).toEqual({ lat: 29.1492, lng: 75.7217 });
  expect(placeOf("", "75")).toBe(null);
  expect(placeOf("0", "0")).toBe(null);
  expect(placeOf("91", "75")).toBe(null);
  expect(placeOf("29", "abc")).toBe(null);
});

test("a message about the bus leads to the bus page", () => {
  expect(["bus_on", "bus_near"].map((kind) => aboutOf({ kind }))).toEqual(["BUS", "BUS"]);
});
