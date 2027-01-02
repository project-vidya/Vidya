import i18n from "i18next";
import { expect, test } from "vitest";
import { Failure } from "./client";
import { allDone, byDay, changedChecks, checkOf, dueText, familyLine, givenText, homeworkRecipients, isLost, nextCheck, nextSchoolDay, noSchool, textParts, withCheck, withSaved, type HomeworkStudent } from "./homework";
import { textSettings } from "./text";

const links = (text: string) => textParts(text).flatMap((p) => p.link ?? []);

test("homework from class A cannot silently switch to B but can explicitly include B too", () => {
  const a = { class_name: "5", section_name: "A", section_id: 1, subject_ids: [10, 11] };
  const b = { class_name: "5", section_name: "B", section_id: 2, subject_ids: [10, 12] };
  const places = { sections: [a, b], subjects: [10, 11, 12].map((id) => ({ id, name: String(id) })) };
  expect(homeworkRecipients(places, 1, 12, [1]).sections).toEqual([]);
  expect(homeworkRecipients(places, 1, 10, []).sections).toEqual([a]);
  expect(homeworkRecipients(places, 1, 10, [2]).sections).toEqual([a, b]);
  expect(homeworkRecipients(places, 1, 11, [2]).sections).toEqual([a]);
  expect(homeworkRecipients(places, 3, 12, [2]).subjects).toEqual([]);
  expect(homeworkRecipients(places, undefined, 12, []).sections).toEqual([b]);
  expect(homeworkRecipients(places, undefined, 10, []).sections).toEqual([]);
});

test("a text is cut into words and links", () => {
  expect(textParts("Read https://ncert.nic.in/a.pdf\nand learn")).toEqual([
    { text: "Read " }, { text: "https://ncert.nic.in/a.pdf", link: "https://ncert.nic.in/a.pdf" }, { text: "\nand learn" },
  ]);
  expect(textParts("Page 5")).toEqual([{ text: "Page 5" }]);
  expect(textParts("")).toEqual([]);
});

test("nothing of a text is lost, whatever stands in it", () => {
  for (const text of ["https://a.in/x, https://b.in.", "<b>https://a.in</b>", "https://", "(https://a.in/x_(1))।", "https://me@a.in https://a.in"])
    expect(textParts(text).map((p) => p.text).join("")).toBe(text);
});

test("the end of a sentence does not belong to a link", () => {
  expect(links("See https://a.in/x. Or (https://b.in/y), or https://c.in/z_(1)?")).toEqual(["https://a.in/x", "https://b.in/y", "https://c.in/z_(1)"]);
  expect(links("यह देखें: https://a.in/पाठ। फिर “https://b.in/?q=1&r=2”")).toEqual(["https://a.in/पाठ", "https://b.in/?q=1&r=2"]);
});

test("only https is a link, and none that hides where it goes", () => {
  expect(links("http://a.in javascript:alert(1) file:///a intent://a www.a.in xhttps://a.in https:// https://... https://google.com@a.in https://a:b@c.in/x https://google.com\\@a.in")).toEqual([]);
});

test("the last day in words", async () => {
  await i18n.init({ ...textSettings, lng: "en" });
  expect(["2026-12-31", "2027-01-01", "2027-01-02", "2026-12-30"].map((d) => dueText(d, "2026-12-31"))).toEqual(["Today", "Tomorrow", "Saturday, 02/01/2027", "Wednesday, 30/12/2026"]);
});

test("the day homework was given in words", async () => {
  await i18n.init({ ...textSettings, lng: "en" });
  expect(["2026-12-31", "2026-12-30", "2026-12-28"].map((d) => givenText(d, "2026-12-31"))).toEqual(["Today", "Wednesday, 30/12/2026", "Monday, 28/12/2026"]);
});

test("a last day without school says why, and a new one starts on a school day", async () => {
  await i18n.init({ ...textSettings, lng: "en" });
  const diwali = { id: 7, kind: "HOLIDAY" as const, title: "Diwali", from_date: "2026-11-07", to_date: "2026-11-09", classes: [] };
  const year = { closed: [{ on: "2026-11-07", entry_id: 7 }, { on: "2026-11-08" }], partly: ["2026-11-09"], entries: [{ ...diwali, id: 6, title: "Fair" }, diwali] };
  expect(["2026-11-07", "2026-11-08", "2026-11-09", "2026-11-10"].map((on) => noSchool(year, on))).toEqual([
    "No school on this day: Diwali", "No school on this day: Weekly day off", "Some classes have no school on this day", null,
  ]);
  expect([nextSchoolDay("2026-11-06", "2027-03-31", year.closed), nextSchoolDay("2026-11-06", "2027-03-31"), nextSchoolDay("2026-11-06", "2026-11-07", year.closed), nextSchoolDay("2027-03-31", "2027-03-31")])
    .toEqual(["2026-11-09", "2026-11-07", "2026-11-07", "2027-03-31"]);
});

test("the diary goes by the day homework was given, the newest first", () => {
  const row = (id: number, given_on: string) => ({ id, given_on });
  // As the server sends them over two pages: the newest first, and one day across both
  const rows = [row(9, "2026-12-30"), row(8, "2026-12-30"), row(7, "2026-12-28"), row(6, "2026-12-29"), row(5, "2026-12-28")];
  expect(byDay(rows)).toEqual([
    { day: "2026-12-30", rows: [row(9, "2026-12-30"), row(8, "2026-12-30")] },
    { day: "2026-12-29", rows: [row(6, "2026-12-29")] },
    { day: "2026-12-28", rows: [row(7, "2026-12-28"), row(5, "2026-12-28")] },
  ]);
  expect(byDay([])).toEqual([]);
});

test("what the teacher noted counts more than what the child says", () => {
  const at = "2026-12-30T10:00:00Z";
  expect(familyLine({ status: "REDO", said_done_at: at }, true)).toBe("checked");
  expect(familyLine({ status: "CHECKED" }, false)).toBe("checked");
  expect(familyLine({ said_done_at: at }, true)).toBe("said");
  // The parent reads it too, but cannot say it
  expect(familyLine({ said_done_at: at }, false)).toBe("said");
  expect(familyLine({ status: null, said_done_at: null }, true)).toBe("say");
  expect(familyLine({}, false)).toBe("nothing");
});

const child = (id: number, status: HomeworkStudent["status"] = null, remarks: string | null = null): HomeworkStudent => ({ id, student_id: `${id}`, name: `Child ${id}`, status, remarks });

test("a tap goes through all checks and back to nothing", () => {
  expect([null, "CHECKED", "REDO", "NOT_DONE"].map((x) => nextCheck(x as null))).toEqual(["CHECKED", "REDO", "NOT_DONE", null]);
});

test("only what was changed is sent", () => {
  const rows = [child(1), child(2, "CHECKED", "Good"), child(3, "REDO", "Page 2"), child(4, "NOT_DONE"), child(5)];
  expect(changedChecks(rows, {})).toEqual([]);
  // Back to what it was, a space more, and words for a child without a check
  expect(changedChecks(rows, { 2: { status: "CHECKED" }, 3: { remarks: "Page 2 " }, 5: { remarks: "Hm" } })).toEqual([]);
  // The other half stays what it is, and with the check the words go too
  expect(changedChecks(rows, { 1: { status: "CHECKED" }, 2: { status: "REDO" }, 3: { status: null }, 4: { remarks: " Ill " } })).toEqual([
    { id: 1, status: "CHECKED", remarks: null }, { id: 2, status: "REDO", remarks: "Good" },
    { id: 3, status: null, remarks: null }, { id: 4, status: "NOT_DONE", remarks: "Ill" },
  ]);
});

test("a draft forgets what is as it was, and keeps typed words over a tap", () => {
  const row = child(1);
  const tapped = withCheck({ 2: { status: null } }, row, { status: "CHECKED" });
  expect(withCheck(tapped, row, { status: null })).toEqual({ 2: { status: null } });
  const typed = withCheck(withCheck(tapped, row, { remarks: "Page 2" }), row, { status: null });
  expect(checkOf(row, withCheck(typed, row, { status: "REDO" }))).toEqual({ status: "REDO", remarks: "Page 2" });
});

test("after a save nothing is left to send", () => {
  const rows = [child(1), child(2, "CHECKED", "Good"), child(3, "REDO")];
  const draft = { 1: { status: "REDO" as const, remarks: " Page 2" }, 2: { status: null } };
  const saved = withSaved(rows, changedChecks(rows, draft));
  expect([changedChecks(saved, draft), saved[2]]).toEqual([[], rows[2]]);
});

test("all done leaves those alone who have a check", () => {
  const rows = [child(1), child(2, "NOT_DONE"), child(3, "CHECKED"), child(4)];
  const draft = allDone(rows, { 3: { status: null }, 4: { status: "REDO" } });
  expect(rows.map((r) => checkOf(r, draft).status)).toEqual(["CHECKED", "NOT_DONE", "CHECKED", "REDO"]);
});

test("only without a clear answer nobody knows whether it was saved", () => {
  const lost = ["offline", "server_error", "homework_exists", "homework_changed", "not_found"].filter((code) => isLost(new Failure(code)));
  expect([lost, isLost(null)]).toEqual([["offline", "server_error"], false]);
});
