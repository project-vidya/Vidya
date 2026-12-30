import i18n from "i18next";
import { dayText } from "./attendance";
import { Failure, type Schema } from "./client";
import en from "./en.json";
import hi from "./hi.json";

export const textSettings = {
  resources: { en: { translation: en }, hi: { translation: hi } },
  fallbackLng: "en",
  interpolation: { escapeValue: false }, // React escapes
};

export function errorText(e: unknown): string {
  const { code, days } = e instanceof Failure ? e : { code: "unknown", days: [] };
  const text = i18n.exists(`error.${code}`) ? i18n.t(`error.${code}`) : i18n.t("error.unknown");
  // The first ones are enough to find them: a long leave can have a hundred
  return days.length ? `${text} (${days.slice(0, 5).map(dayText).join(", ")}${days.length > 5 ? ", …" : ""})` : text;
}

/** The Hindi name when Hindi is chosen and there is one. */
export const localName = (s: { name: string; name_hi?: string | null }) =>
  (i18n.language === "hi" && s.name_hi) || s.name;

/** The same for something in the calendar. A weekly day off has no title. */
export const localTitle = (x: { title?: string | null; title_hi?: string | null }) => (i18n.language === "hi" && x.title_hi) || x.title || "";

const numberFormat = new Intl.NumberFormat("en-IN");
/** 1,20,000 */
export const number = (n: number) => numberFormat.format(n);

const whenFormat = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Asia/Kolkata",
  hourCycle: "h12",
});
/** 25/12/2026, 9:30 am, always India time. */
export const when = (iso: string) => whenFormat.format(new Date(iso));

/** IDs typed or pasted from Excel, with spaces, commas or new lines between them. */
export const splitIds = (text: string) => [...new Set(text.split(/[\s,;]+/).filter(Boolean))];

/** Who a notification can go to. */
export const audiences = ["SCHOOL", "STUDENT", "PARENT", "TEACHER", "SECTION", "PEOPLE"] as const;
export type To = (typeof audiences)[number];
/** `section`: only for a message to one class. 0 is none, which the server refuses. */
export const audience = (to: To, ids: string, section = 0): Schema["Audience"] =>
  to === "SCHOOL" ? { to } : to === "SECTION" ? { to, section_id: section } : to === "PEOPLE" ? { to, login_ids: splitIds(ids) } : { to: "ROLE", role: to };

const clockFormat = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" });
/** Only the time of day, for something that happened today */
export const clock = (utc: string) => clockFormat.format(new Date(utc));

/** Where a bus is, in words. After three minutes without news the place on the map is no longer true. */
export function busState(live: { at?: string | null } | null | undefined, now = Date.now()): { key: string; at?: string } {
  if (!live) return { key: "bus.notStarted" };
  if (!live.at) return { key: "bus.waiting" };
  return { key: now - Date.parse(live.at) > 180_000 ? "bus.old" : "bus.seen", at: clock(live.at) };
}

/** Monday first, with the bit that each day has in `weekdays` of a bus trip */
export const weekdays = () => Array.from({ length: 7 }, (_, i) => ({
  bit: 1 << i,
  // 1 January 2024 was a Monday
  name: new Intl.DateTimeFormat(i18n.language, { weekday: "short", timeZone: "UTC" }).format(Date.UTC(2024, 0, 1 + i)),
}));

/**
 * What a school would usually do with a section at the end of the year: the same section of the next
 * class, else its first one; the last class passes out. Only fills the form, nothing is saved by it.
 * `classes` in the order of the school, lowest first.
 */
export function moveUpSuggestion(classes: Schema["ClassRow"][], sectionId: number): { outcome: Schema["Outcome"]; section_id: number | null } {
  const at = classes.findIndex((c) => c.sections.some((s) => s.id === sectionId));
  const name = classes[at]?.sections.find((s) => s.id === sectionId)?.name;
  if (at >= 0 && at === classes.length - 1) return { outcome: "PASSED_OUT", section_id: null };
  const next = at < 0 ? [] : classes[at + 1]!.sections;
  const to = next.find((s) => s.name === name) ?? next[0];
  return to ? { outcome: "PROMOTED", section_id: to.id } : { outcome: "STUDYING", section_id: null };
}
