import i18n from "i18next";
import { expect, test } from "vitest";
import { calendarDay, entriesIn, holidays, type CalendarEntry } from "./calendar";
import { localTitle } from "./text";

const entry = (id: number, kind: CalendarEntry["kind"], from_date: string, to_date = from_date, classes: number[] = []): CalendarEntry =>
  ({ id, kind, title: `Entry ${id}`, from_date, to_date, classes: classes.map((c) => ({ id: c, name: String(c) })) });

test("an entry belongs to every month it touches", () => {
  const entries = [entry(1, "HOLIDAY", "2026-10-28", "2026-11-02"), entry(2, "EVENT", "2026-11-30"), entry(3, "EVENT", "2026-12-01")];
  expect(entriesIn(entries, "2026-11-01", "2026-11-30").map((e) => e.id)).toEqual([1, 2]);
  expect(entriesIn(entries, "2026-11-03", "2026-11-29")).toEqual([]);
});

test("a day looks as the server has decided", () => {
  const entries = [
    entry(1, "HOLIDAY", "2026-11-08", "2026-11-12"), entry(2, "SCHOOL_DAY", "2026-11-11", "2026-11-11", [10]), entry(3, "EVENT", "2026-11-12"),
    entry(4, "HOLIDAY", "2026-11-14", "2026-11-15", [1]), entry(5, "EVENT", "2026-11-17"),
  ];
  const closed = [{ on: "2026-11-08", entry_id: 1 }, { on: "2026-11-12", entry_id: 1 }, { on: "2026-11-15" }];
  const look = (day: number) => {
    const x = calendarDay({ entries, closed }, `2026-11-${String(day).padStart(2, "0")}`);
    return [x.look, x.more];
  };
  expect([look(8), look(12)]).toEqual([["HOLIDAY", false], ["HOLIDAY", true]]);
  // One class has school on a holiday
  expect(look(11)).toEqual(["SCHOOL_DAY", false]);
  // Only class 1 has a holiday, then all have Sunday
  expect([look(14), look(15)]).toEqual([[null, true], ["DAY_OFF", false]]);
  expect([look(17), look(18)]).toEqual([[null, true], [null, false]]);
});

test("days of one holiday that follow each other are one line, weekly days off are none", () => {
  const day = (on: string, title?: string) => ({ on: `2026-11-${on}`, title });
  const closed = [day("01"), day("08", "Diwali"), day("09", "Diwali"), day("10", "Bhai Dooj"), day("15"), day("24", "Guru Nanak Jayanti"), day("26", "Guru Nanak Jayanti")];
  expect(holidays(closed).map((x) => [x.title, x.on.slice(8), x.to.slice(8)])).toEqual([
    ["Diwali", "08", "09"], ["Bhai Dooj", "10", "10"], ["Guru Nanak Jayanti", "24", "24"], ["Guru Nanak Jayanti", "26", "26"],
  ]);
});

test("a title is in Hindi when there is one", async () => {
  await i18n.init({ lng: "hi" });
  expect([localTitle({ title: "Holi", title_hi: "होली" }), localTitle({ title: "Sports day" }), localTitle({})]).toEqual(["होली", "Sports day", ""]);
  await i18n.changeLanguage("en");
  expect(localTitle({ title: "Holi", title_hi: "होली" })).toBe("Holi");
});
