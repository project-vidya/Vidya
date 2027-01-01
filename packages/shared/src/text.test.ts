import { expect, test } from "vitest";
import en from "./en.json";
import hi from "./hi.json";
import { busState, clock, moveUpSuggestion, splitIds } from "./text";

const keys = (o: object, at = ""): string[] =>
  Object.entries(o).flatMap(([k, v]) => (typeof v === "string" ? [at + k] : keys(v as object, `${at}${k}.`)));
const holes = (s: string) => (s.match(/{{\w+}}/g) ?? []).sort();
const at = (o: object, key: string) =>
  key.split(".").reduce<unknown>((x, k) => (x as Record<string, unknown>)[k], o) as string;

test("Hindi and English have the same texts", () => {
  expect(keys(hi).sort()).toEqual(keys(en).sort());
  for (const k of keys(en)) expect(holes(at(hi, k)), k).toEqual(holes(at(en, k)));
});

test("every error code of the server has a text", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const dir = `${import.meta.dirname}/../../../apps/api/src`;
  const code = readdirSync(dir, { recursive: true })
    .filter((file): file is string => typeof file === "string" && file.endsWith(".rs"))
    .map((f) => readFileSync(`${dir}/${f}`, "utf8").split("#[cfg(test)]")[0])
    .join("\n");
  const found = [
    ...code.matchAll(/\bbad\(\s*"(\w+)"/g),
    ...code.matchAll(/\berr\([^"]*?"(\w+)"/g),
    ...code.matchAll(/\bwrong\([^"]*"\w+", "(\w+)"/g),
    ...code.matchAll(/\bwrong\(key, "(\w+)"/g),
  ].map((m) => m[1]!);
  expect(found.length).toBeGreaterThan(30);
  for (const c of new Set(found)) expect(Object.keys(en.error), c).toContain(c);
});

test("IDs can be typed or pasted from Excel", () => {
  expect(splitIds(" 1001, P1001;T1\r\n1002\t1001\n")).toEqual(["1001", "P1001", "T1", "1002"]);
  expect(splitIds(" ,\n")).toEqual([]);
});

test("a bus that is silent for three minutes is called old", () => {
  const now = Date.parse("2026-12-25T02:00:00Z");
  expect(busState(null, now).key).toBe("bus.notStarted");
  expect(busState({ at: null }, now).key).toBe("bus.waiting");
  expect(busState({ at: "2026-12-25T01:58:00Z" }, now)).toEqual({ key: "bus.seen", at: clock("2026-12-25T01:58:00Z") });
  expect(busState({ at: "2026-12-25T01:56:00Z" }, now).key).toBe("bus.old");
  expect(clock("2026-12-25T01:56:00Z")).toMatch(/07:26/);
});

test("moving up suggests the same section of the next class, and the last class passes out", () => {
  const section = (id: number, name: string) => ({ id, name, students: 0, codes: false });
  const classes = [
    { id: 1, name: "1", sections: [section(11, "A"), section(12, "B")] },
    { id: 2, name: "2", sections: [section(21, "A"), section(22, "B")] },
    { id: 3, name: "3", sections: [section(31, "A")] },
    { id: 4, name: "4", sections: [] },
    { id: 5, name: "5", sections: [section(51, "A")] },
  ];
  expect(moveUpSuggestion(classes, 12)).toEqual({ outcome: "PROMOTED", section_id: 22 });
  expect(moveUpSuggestion(classes, 22)).toEqual({ outcome: "PROMOTED", section_id: 31 });
  expect(moveUpSuggestion(classes, 31)).toEqual({ outcome: "STUDYING", section_id: null });
  expect(moveUpSuggestion(classes, 51)).toEqual({ outcome: "PASSED_OUT", section_id: null });
  expect(moveUpSuggestion(classes, 99)).toEqual({ outcome: "STUDYING", section_id: null });
});
