import i18n from "i18next";
import { addDays, dayText, weekdayText } from "./attendance";
import { entriesIn, whyClosed, type SchoolCalendar } from "./calendar";
import { Failure, type Schema } from "./client";

// Homework, for people and in the code. Only the module key stays ASSIGNMENTS

export type HomeworkCheck = Schema["HomeworkCheck"];
export type HomeworkStudent = Schema["HomeworkStudent"];
/** In the order in which they are offered. `null`, nothing noted yet, comes after them */
export const allChecks = ["CHECKED", "REDO", "NOT_DONE"] as const satisfies readonly HomeworkCheck[];

/** A class shortcut always includes that class. Other classes are opt-in, even after a change of subject. */
export function homeworkRecipients(
  places: Pick<Schema["HomeworkPlaces"], "sections" | "subjects">,
  section: number | undefined,
  subjectId: number | undefined,
  chosen: number[],
) {
  const anchor = places.sections.find((x) => x.section_id === section);
  const subjects = section === undefined ? places.subjects : places.subjects.filter((x) => anchor?.subject_ids.includes(x.id));
  const subject = subjects.length === 1 ? subjects[0] : subjects.find((x) => x.id === subjectId);
  const here = places.sections.filter((x) => subject && x.subject_ids.includes(subject.id));
  const required = anchor ?? (here.length === 1 ? here[0] : undefined);
  const sections = here.filter((x) => x === required || chosen.includes(x.section_id));
  return { subjects, subject, here, required, sections };
}

/** Nobody knows whether it was saved: the answer never came. */
export const isLost = (e: unknown) => e instanceof Failure && ["offline", "server_error", "unknown"].includes(e.code);

const LINK = /\bhttps:\/\/[^\s<>"“”]+/gi;
/** Cuts a text into words and links, in their order. Only https, and no name before the address: it can look like another site. */
export function textParts(text: string): { text: string; link?: string }[] {
  const parts: { text: string; link?: string }[] = [];
  let from = 0;
  const add = (to: number, link?: string) => {
    if (to > from) parts.push({ text: text.slice(from, to), ...(link && { link }) });
    from = to;
  };
  for (const m of text.matchAll(LINK)) {
    let link = m[0];
    // What ends the sentence does not belong to the link, nor does a bracket that was opened before it
    while (/[.,;:!?।'’*\]]$/.test(link) || (link.endsWith(")") && link.split(")").length > link.split("(").length)) link = link.slice(0, -1);
    if (!/^https:\/\/[^/?#@\\]+([/?#]|$)/i.test(link)) continue;
    add(m.index);
    add(m.index + link.length, link);
  }
  add(text.length);
  return parts;
}

/** The last day: Today, Tomorrow, else Monday, 04/01/2027 */
export const dueText = (due_on: string, today: string) =>
  due_on === today ? i18n.t("homework.today") : due_on === addDays(today, 1) ? i18n.t("homework.tomorrow") : `${weekdayText(due_on)}, ${dayText(due_on)}`;

/** A note beside a last day on which there is no school. It can still be chosen. */
export function noSchool({ closed, partly, entries }: Pick<SchoolCalendar, "closed" | "partly" | "entries">, on: string): string | null {
  const off = closed.find((x) => x.on === on);
  if (off) return i18n.t("homework.noSchool", { why: whyClosed(entriesIn(entries, on, on).find((e) => e.id === off.entry_id) ?? {}) });
  return partly.includes(on) ? i18n.t("homework.partly") : null;
}

/** The first school day after today, as far as the calendar is known: what a new assignment starts with. */
export function nextSchoolDay(today: string, last: string, closed: { on: string }[] = []) {
  let on = addDays(today, 1);
  while (on < last && closed.some((x) => x.on === on)) on = addDays(on, 1);
  return on < last ? on : last;
}

// ---- The diary of a family

/** The days on which homework was given, the newest first, each with its homework in the order of `rows`. `rows` come the newest first, over several pages. */
export function byDay<R extends { given_on: string }>(rows: R[]): { day: string; rows: R[] }[] {
  const days = new Map<string, R[]>();
  for (const r of rows) days.set(r.given_on, [...(days.get(r.given_on) ?? []), r]);
  return [...days].sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0)).map(([day, rows]) => ({ day, rows }));
}

/** The day homework was given: Today, else Monday, 28/12/2026. A diary looks back, so there is no Tomorrow. */
export const givenText = (day: string, today: string) => (day === today ? i18n.t("homework.today") : `${weekdayText(day)}, ${dayText(day)}`);

/** What a family reads under one homework. What the teacher noted counts; until then the child's own word, which only the child can give or take back. */
export function familyLine(row: { status?: HomeworkCheck | null; said_done_at?: string | null }, maySayDone: boolean): "checked" | "said" | "say" | "nothing" {
  if (row.status) return "checked";
  if (row.said_done_at) return "said";
  return maySayDone ? "say" : "nothing";
}

// ---- What a teacher notes for each child

export type OneCheck = { status: HomeworkCheck | null; remarks: string };
/** By the `id` of the child, only what was changed and is not saved. The other half stays what the server has. */
export type CheckDraft = Record<number, Partial<OneCheck>>;

/** What stands on the screen for a child: the draft, else what was saved. */
export const checkOf = (row: HomeworkStudent, draft: CheckDraft): OneCheck => ({ status: row.status ?? null, remarks: row.remarks ?? "", ...draft[row.id] });

/** The draft with a change of one child. Back to what was saved is no change any more, but typed words stay. */
export function withCheck(draft: CheckDraft, row: HomeworkStudent, change: Partial<OneCheck>): CheckDraft {
  const { [row.id]: before, ...others } = draft;
  const now = { ...before, ...change };
  return now.remarks === undefined && now.status === (row.status ?? null) ? others : { ...others, [row.id]: now };
}

/** What has to be saved. Without a status there are no remarks, so they alone are no change. */
export const changedChecks = (rows: HomeworkStudent[], draft: CheckDraft): Schema["CheckHomework"]["students"] =>
  rows.flatMap((row) => {
    const [now, was] = [checkOf(row, draft), checkOf(row, {})];
    const remarks = now.remarks.trim();
    if (now.status === was.status && (!now.status || remarks === was.remarks)) return [];
    return [{ id: row.id, status: now.status, remarks: (now.status && remarks) || null }];
  });

/** The children as they are after such a save */
export const withSaved = (rows: HomeworkStudent[], saved: ReturnType<typeof changedChecks>): HomeworkStudent[] =>
  rows.map((row) => ({ ...row, ...saved.find((x) => x.id === row.id) }));

/** A tap goes on to the next one, and after the last one back to nothing. */
export const nextCheck = (status: HomeworkCheck | null): HomeworkCheck | null => allChecks[status ? allChecks.indexOf(status) + 1 : 0] ?? null;

/** Everybody without a check gets "done". */
export const allDone = (rows: HomeworkStudent[], draft: CheckDraft): CheckDraft =>
  rows.reduce((d, row) => (checkOf(row, d).status ? d : { ...d, [row.id]: { ...d[row.id], status: "CHECKED" as const } }), draft);
