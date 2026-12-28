import { expect, test } from "vitest";
import type { Schema } from "./client";
import { asPlan, compare, decide, groupsOf, inPlan, withHidden, type Module } from "./groups";

type Part = Schema["SchoolModule"];
const part = (module: Module, group: Module | null, more: Partial<Part> = {}): Part =>
  ({ module, group, built: true, by_plan: false, switch: null, hidden: false, on: false, ...more });
const set = (on?: boolean) => (on === undefined ? null : { on, ends_on: null, reason: null });
/** Transport as a school can have it. The stops are not built. */
const transport = (byPlan: boolean, group?: boolean, bus?: boolean, stops?: boolean) => [
  part("TRANSPORT", null, { by_plan: byPlan, switch: set(group) }),
  part("BUSES", "TRANSPORT", { by_plan: byPlan, switch: set(bus) }),
  part("BUS_STOPS", "TRANSPORT", { by_plan: byPlan, switch: set(stops), built: false }),
];

// The same table is tested on the server, in `tests/api.rs`
test("the own switch decides, else that of the group, else the plan", () => {
  for (const plan of [true, false])
    for (const group of [undefined, true, false])
      for (const own of [undefined, true, false]) {
        const all = transport(plan, group, own, true);
        const [whole, bus, stops] = all.map((m) => decide(all, m).has);
        expect(bus, JSON.stringify({ plan, group, own })).toBe(own ?? group ?? plan);
        expect(stops, "not built").toBe(false);
        expect(whole, "a group is there with one part").toBe(bus);
      }
  const all = transport(false, false, true);
  expect(decide(all, all[1]!).by?.module).toBe("BUSES");
  expect(decide(all, all[2]!).by?.module).toBe("TRANSPORT");
});

test("what a school loses and gets when something changes", () => {
  const names = (x: ReturnType<typeof compare>) => [x.loses, x.gets].map((all) => all.map((m) => m.module));
  expect(names(compare(transport(true), transport(false)))).toEqual([["BUSES"], []]);
  expect(names(compare(transport(false), transport(false, true)))).toEqual([[], ["BUSES"]]);
  // It keeps its own setting when the group is taken away
  expect(names(compare(transport(true, undefined, true), transport(true, false, true)))).toEqual([[], []]);
});

test("a plan names a whole group, or single parts of it", () => {
  const all = transport(false);
  expect(asPlan(all, ["BUS_STOPS", "BUSES"])).toEqual(["TRANSPORT"]);
  expect(asPlan(all, ["BUSES"])).toEqual(["BUSES"]);
  expect(asPlan(all, [])).toEqual([]);
  expect(all.map((m) => inPlan(["TRANSPORT"], m))).toEqual([true, true, true]);
  expect(all.map((m) => inPlan(["BUSES"], m))).toEqual([false, true, false]);
  expect(groupsOf(all).map((g) => [g.group.module, g.parts.length])).toEqual([["TRANSPORT", 2]]);
});

test("a part is off when it is hidden itself or with its group", () => {
  const mine = (module: Module, group: Module | null) => ({ module, group, has: true, on: true, hidden: false, ends_on: null, old_data: false });
  const all = [mine("LMS", null), mine("TIMETABLE", "LMS"), mine("ASSIGNMENTS", "LMS")];
  const on = (list: typeof all) => list.map((m) => m.on);
  const one = withHidden(all, "TIMETABLE", true);
  expect(on(one)).toEqual([true, false, true]);
  const group = withHidden(one, "LMS", true);
  expect(on(group)).toEqual([false, false, false]);
  expect(on(withHidden(group, "LMS", false)), "the one hidden itself stays hidden").toEqual([true, false, true]);
});
