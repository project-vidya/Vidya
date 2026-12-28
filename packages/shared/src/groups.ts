import type { Schema } from "./client";

// Groups of parts, such as LMS or Transport, and what a school has of them. The same rules as in `modules.rs` of the server.

export type Module = Schema["Module"];
type Named = { module: Module; group?: Module | null };
type SchoolPart = Schema["SchoolModule"];

/** Each group with its parts, in the order of the server. */
export const groupsOf = <T extends Named>(all: T[]) =>
  all.filter((m) => !m.group).map((group) => ({ group, parts: all.filter((m) => m.group === group.module) }));

/** In every plan, so it is no choice in a plan. */
export const inEveryPlan = (m: Named) => m.module === "EVERYDAY" || m.group === "EVERYDAY";

/** Whether a plan with these names has it: named itself, or with its whole group. */
export const inPlan = (names: Module[], m: Named) => names.includes(m.module) || (!!m.group && names.includes(m.group));

/** Parts as a plan names them: all parts of a group are the group, which then also gets parts added later. */
export const asPlan = (all: Named[], parts: Module[]) =>
  groupsOf(all).flatMap(({ group, parts: its }) => {
    const named = its.map((p) => p.module).filter((p) => parts.includes(p));
    return named.length === its.length ? [group.module] : named;
  });

/**
 * The one calculation of what a school has, whether it hides it or not. The switch of a part decides, else that of its
 * group, else the plan. `by`: whose switch it was. A group is there with at least one part. The server leaves out ended switches.
 */
export function decide(all: SchoolPart[], m: SchoolPart): { has: boolean; by?: SchoolPart } {
  const by = [m, all.find((x) => x.module === m.group)].find((x) => x?.switch);
  if (!m.group) return { by, has: all.some((p) => p.group === m.module && decide(all, p).has) };
  return { by, has: m.built && (by?.switch?.on ?? m.by_plan) };
}

/** The parts a school loses and gets when it goes from one state to the other. */
export function compare(before: SchoolPart[], after: SchoolPart[]) {
  const had = new Set(before.filter((m) => decide(before, m).has).map((m) => m.module));
  const parts = after.filter((m) => m.group);
  return {
    loses: parts.filter((m) => had.has(m.module) && !decide(after, m).has),
    gets: parts.filter((m) => !had.has(m.module) && decide(after, m).has),
  };
}

/** The list of the school admin after hiding or showing one name: hidden itself or with its group is off. */
export function withHidden(all: Schema["MyModule"][], module: Module, hidden: boolean) {
  const next = all.map((m) => (m.module === module ? { ...m, hidden } : m));
  const hides = (name?: Module | null) => next.some((m) => m.module === name && m.hidden);
  const on = (m: Named & { has: boolean }) => m.has && !hides(m.module) && !hides(m.group);
  return next.map((m) => ({ ...m, on: m.group ? on(m) : next.some((p) => p.group === m.module && on(p)) }));
}
