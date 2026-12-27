import { expect, test } from "vitest";
import en from "./en.json";
import hi from "./hi.json";
import { busState, clock, splitIds } from "./text";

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
  const code = readdirSync(dir)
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
