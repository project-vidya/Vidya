import {
  Failure, addEntry, clockError, countMarks, dropEntry, get, indiaDay, indiaTime, isOlder, isOpen, keep, markFailed, markTaken, markTried, nextEntry, onDay, stopsSending, takenMarks, withMarks,
  type AttendanceDay, type Entry, type Kept,
} from "@vidya/shared";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { uuid } from "expo";
import * as SecureStore from "expo-secure-store";
import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { api, login, type Me, type Schema } from "./api";

/**
 * Attendance without internet: what the phone keeps of the classes somebody may mark, and what waits until the server has it.
 * The rules are in `packages/shared/src/attendance.ts`. Everything is sealed in the secure store.
 * When a login ends, all of it is deleted except what waits: that has no names and goes out when the same person logs in again.
 */
const USER = "attendance_user";
const ME = "attendance_me";
const CLOCK = "attendance_clock";
const LIST = "attendance_day";
const INDEX = "attendance_index";
const sectionKey = (id: number) => `attendance_section_${id}`;
const outKey = (user: number) => `attendance_out_${user}`;

type Day = Omit<AttendanceDay, "now">;
/** `kept`: from this phone, because there is no internet */
export type ShownDay = Day & { kept: boolean };
export type ShownRegister = Kept & { kept: boolean };

/** Whose login it is. `undefined`: not known yet, when the phone has started only the work in the background. */
let user: number | null | undefined;
/** Whether this person marks classes, so that the phone keeps them */
let keeps = false;
/** Whose things have been read from the store */
let loaded: number | null = null;
let list: Day | null = null;
const registers = new Map<number, Kept>();

// ---- What the screens see

type Now = {
  entries: Entry[];
  /** When the server took a register of this section and day, since the app was opened */
  sent: Record<string, string>;
  /** How wrong the clock of this phone is, in milliseconds */
  error: number;
};
let now: Now = { entries: [], sent: {}, error: Number(SecureStore.getItem(CLOCK)) || 0 };
const listeners = new Set<() => void>();
function tell(next: Partial<Now>) {
  now = { ...now, ...next };
  for (const l of listeners) l();
}
const listen = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const useAttendance = () => useSyncExternalStore(listen, () => now);
export const place = (section_id: number, on: string) => `${section_id}:${on}`;

const phoneNow = () => Date.now() + now.error;
/** Today in India, by the clock of the phone and what is known about its error */
export const today = () => indiaDay(phoneNow());
const listenDay = (l: () => void) => {
  const stop = listen(l);
  const front = AppState.addEventListener("change", l);
  const timer = setInterval(l, 20_000);
  return () => { stop(); front.remove(); clearInterval(timer); };
};
/** Changes at midnight, also in an app that was left open. */
export const useToday = () => useSyncExternalStore(listenDay, today);
/** The time of day in India, such as 08:30 */
export const useTime = () => useSyncExternalStore(listenDay, () => indiaTime(phoneNow()));

// ---- The store. The page, a save and the work in the background can come at the same moment, so everything goes one after the other

let chain: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = chain.then(work);
  chain = mine.catch(() => undefined);
  return mine;
}
async function read<T>(key: string): Promise<T | null> {
  const text = await SecureStore.getItemAsync(key);
  try {
    return text ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
}
const write = (key: string, value: unknown) => SecureStore.setItemAsync(key, JSON.stringify(value));

/** `but`: sections whose list stays */
async function wipe(but: number[] = []) {
  const ids = (await read<number[]>(INDEX)) ?? [];
  for (const id of ids) if (!but.includes(id)) await SecureStore.deleteItemAsync(sectionKey(id));
  const left = ids.filter((id) => but.includes(id));
  if (left.length) await write(INDEX, left);
  else await SecureStore.deleteItemAsync(INDEX);
  for (const key of [LIST, CLOCK, ME, USER]) await SecureStore.deleteItemAsync(key);
}

/** The login has ended. The next person on this phone must not find the names of a class. */
export function forgetClass() {
  user = null;
  loaded = null;
  keeps = false;
  list = null;
  registers.clear();
  tell({ entries: [], sent: {}, error: 0 });
  return inTurn(wipe);
}

/** Somebody is logged in, by the server or by what this phone kept. `marks`: this person marks classes. */
export async function begin(me: Me, marks: boolean) {
  const known = loaded === me.id && keeps === marks;
  user = me.id;
  keeps = marks;
  await inTurn(async () => {
    if (!known) {
      const same = (await read<number>(USER)) === me.id;
      // Whoever marks no classes any more may still have to tell the office whose mark was not taken
      if (!same || !marks) {
        await wipe(same ? ((await read<Entry[]>(outKey(me.id))) ?? []).map((e) => e.section_id) : []);
        await write(USER, me.id);
      }
    }
    if (marks) await write(ME, me);
    if (known) return;
    const [day, ids, entries] = [await read<Day>(LIST), (await read<number[]>(INDEX)) ?? [], (await read<Entry[]>(outKey(me.id))) ?? []];
    const kept = [];
    for (const id of ids) kept.push(await read<Kept>(sectionKey(id)));
    if (user !== me.id) return;
    loaded = me.id;
    list = day;
    registers.clear();
    for (const k of kept) if (k) registers.set(k.section_id, k);
    tell({ entries });
  });
}

/** Who was logged in here last, for a start of the app without internet. Only of those who mark classes. */
export const keptMe = () => inTurn(() => read<Me>(ME));

/** For answers that arrive when their person has logged out already */
const still = (of: number | null | undefined) => typeof of === "number" && user === of;

function learnClock(serverNow: string) {
  const error = clockError(serverNow, Date.now());
  // The way of the answer takes a moment each time
  if (Math.abs(error - now.error) < 2_000) return;
  tell({ error });
  if (keeps) void inTurn(async () => { if (keeps) await write(CLOCK, error); }).catch(() => undefined);
}

/** In memory at once, for the screens; the store follows. */
function keepRegister(k: Kept) {
  const of = user;
  registers.set(k.section_id, k);
  return inTurn(async () => {
    if (!still(of)) return;
    const ids = (await read<number[]>(INDEX)) ?? [];
    // The index first: what stands in it is found when all is deleted
    if (!ids.includes(k.section_id)) await write(INDEX, [...ids, k.section_id]);
    await write(sectionKey(k.section_id), k);
  });
}

/** The sections of today. Lists of those this person does not mark any more go, except while something here needs their names. */
function keepList(day: Day) {
  const of = user;
  list = day;
  const gone = [...registers.keys()].filter((id) => !day.sections.some((s) => s.section_id === id) && !now.entries.some((e) => e.section_id === id));
  for (const id of gone) registers.delete(id);
  return inTurn(async () => {
    if (!still(of)) return;
    await write(LIST, day);
    if (!gone.length) return;
    for (const id of gone) await SecureStore.deleteItemAsync(sectionKey(id));
    await write(INDEX, ((await read<number[]>(INDEX)) ?? []).filter((id) => !gone.includes(id)));
  });
}

// ---- Loading: from the server, and without internet from this phone

/** No internet, or a server that is ill: then the phone goes on with what it has. */
export const isAway = (e: unknown) => e instanceof Failure && ["offline", "server_error"].includes(e.code);

/** What the phone keeps for this day, at once */
export function keptRegister(id: number, on: string): ShownRegister | undefined {
  const kept = registers.get(id);
  const k = kept && on === today() ? onDay(kept, on) : null;
  // The list of today knows of a holiday that this register, perhaps of an earlier day, does not. A day that was marked counts
  const day = k && !k.saved && list?.on === on ? list.sections.find((s) => s.section_id === id && s.closed) : undefined;
  return k ? { ...k, ...(day && { closed: day.closed, may: day.may }), kept: true } : undefined;
}
export function keptDay(on: string): ShownDay | undefined {
  if (!list || on !== today()) return undefined;
  const sections = list.sections.map((s) => {
    const k = keptRegister(s.section_id, on);
    if (k) return { ...s, saved: k.saved, counts: countMarks(k.students), without: k.saved ? k.students.filter((x) => !x.mark).length : k.students.length, may: k.may, closed: k.closed };
    return list!.on === on ? s : { ...s, saved: null, closed: null, counts: countMarks([]) };
  });
  return { today: on, on, year_starts_on: list.year_starts_on, sections, kept: true };
}

/** Names for the ids of children who were on the list of this section, also of those who have left it. After a new login there are none. */
export function keptNames(section_id: number, ids: number[]) {
  const k = registers.get(section_id);
  return k ? [...k.students, ...k.gone].filter((x) => ids.includes(x.id)) : [];
}

export async function loadDay(on: string): Promise<ShownDay> {
  const of = user;
  try {
    // Of today without a date: the server knows better which day it is
    const { now: clock, ...day } = await get(api.GET("/api/v1/attendance", { params: { query: on === today() ? {} : { on } } }));
    if (!still(of)) throw new Failure("signed_out");
    learnClock(clock);
    if (keeps && day.on === day.today) await keepList(day).catch(() => undefined);
    return { ...day, kept: false };
  } catch (e) {
    const kept = isAway(e) && still(of) ? keptDay(on) : undefined;
    if (kept) return kept;
    throw e;
  }
}

export async function loadRegister(id: number, on: string): Promise<ShownRegister> {
  const of = user;
  try {
    const r = await get(api.GET("/api/v1/attendance/sections/{id}", { params: { path: { id }, query: { on } } }));
    if (!still(of)) throw new Failure("signed_out");
    learnClock(r.now);
    const before = registers.get(id);
    // It was on its way while a save went through
    if (before?.on === on && isOlder(r, before)) return { ...before, kept: false };
    const k = keep(r, before);
    // One that can only be looked at is kept when it was marked here before, such as after a correction by the office. And on a day without school, for the next one
    if (keeps && r.on === r.today && (r.may !== "NO" || r.closed || before)) await keepRegister(k).catch(() => undefined);
    return { ...k, kept: false };
  } catch (e) {
    const kept = isAway(e) && still(of) ? keptRegister(id, on) : undefined;
    if (kept) return kept;
    throw e;
  }
}

/** With something from this phone on the screen, look again soon for the server. */
const soon = (q: { state: { data?: { kept: boolean } } }) => (q.state.data?.kept ? 30_000 : false);
const dayQuery = (on: string) => ({ queryKey: ["attendance", "day", on], queryFn: () => loadDay(on), placeholderData: () => keptDay(on), refetchInterval: soon });
const registerQuery = (id: number, on: string) => ({ queryKey: ["attendance", "section", id, on], queryFn: () => loadRegister(id, on), refetchInterval: soon });
export const useDay = (on: string, enabled = true) => useQuery({ ...dayQuery(on), enabled });
export const useRegister = (id: number, on: string) => useQuery({ ...registerQuery(id, on), placeholderData: () => keptRegister(id, on), refetchOnMount: "always" });

/** Up to so many sections are loaded before anybody opens them, to be there without internet. */
const AHEAD = 5;
export function usePrepare(enabled: boolean) {
  const client = useQueryClient();
  const on = useToday();
  const { data } = useDay(on, enabled);
  useEffect(() => {
    if (!enabled || !data || data.kept || data.on !== on) return;
    for (const s of data.sections.filter((x) => x.may !== "NO" || x.closed).slice(0, AHEAD)) void client.prefetchQuery(registerQuery(s.section_id, on));
  }, [enabled, data, on, client]);
}

// ---- What waits

/** Every change is in the store before anything else happens with it. */
const change = (of: number, how: (queue: Entry[]) => Entry[]) => inTurn(async () => {
  const before = (await read<Entry[]>(outKey(of))) ?? [];
  const entries = how(before);
  if (JSON.stringify(entries) === JSON.stringify(before)) return entries;
  if (entries.length) await write(outKey(of), entries);
  else await SecureStore.deleteItemAsync(outKey(of));
  if (user === of) tell({ entries });
  return entries;
});

/** Kept on the phone first, then sent. Throws when the phone cannot keep it. */
export async function saveRegister(e: Pick<Entry, "section_id" | "label" | "on" | "based_on" | "marks">) {
  if (typeof user !== "number") throw new Failure("signed_out");
  await change(user, (q) => addEntry(q, { ...e, client_id: uuid.v4(), marked_at: new Date(phoneNow()).toISOString(), state: "waiting" }));
  void sendWaiting();
}

export async function removeEntry(id: string) {
  if (typeof user === "number") await change(user, (q) => dropEntry(q, id));
}

/** Told about each answer, so that no screen shows what was there before */
let onTaken: (e: Entry, version: number) => Promise<unknown> = () => Promise.resolve();
let onRefused: (code: string) => void = () => {};

/** What the phone keeps has the marks now, too. Children who were left out keep what they had. */
const afterSave = <T extends Kept>(k: T, e: Entry, version: number, by: string): T =>
  ({
    ...k, version, saved: { at: e.marked_at, by, corrected: false }, closed: null,
    students: withMarks(k.students, e.marks).map((x) => (e.leave_instead?.includes(x.id) ? { ...x, on_leave: true } : x)),
  });

async function taken(of: number, e: Entry, saved: Schema["SavedRegister"]) {
  const mine = { ...e, marks: takenMarks(e.marks, saved), leave_instead: saved.leave_instead };
  const k = registers.get(e.section_id) ?? (await inTurn(() => read<Kept>(sectionKey(e.section_id))));
  if (k?.on === e.on && !isOlder(saved, k) && still(of)) await keepRegister(afterSave(k, mine, saved.version, (await keptMe())?.name ?? "")).catch(() => undefined);
  await onTaken(mine, saved.version);
  await change(of, (q) => markTaken(q, e.client_id, saved));
  if (still(of)) tell({ sent: { ...now.sent, [place(e.section_id, e.on)]: new Date(phoneNow()).toISOString() } });
}

async function round() {
  if (user === undefined) user = await inTurn(() => read<number>(USER));
  const of = user;
  if (typeof of !== "number") return;
  const done = new Set<string>();
  let reached = false;
  let queue = await change(of, (q) => q);
  for (;;) {
    const e = nextEntry(queue, done);
    // Without internet these two throw, and what was never sent can still be replaced
    if (!e || !(await login.ready()) || !still(of)) return;
    // A token from before says nothing about the internet now
    if (!reached) await get(api.GET("/api/v1/health"));
    reached = true;
    if (!still(of)) return;
    done.add(e.client_id);
    // It is still the next one only if no newer save has taken its place
    queue = await change(of, (q) => markTried(q, e.client_id));
    const mine = queue.find((x) => x.client_id === e.client_id);
    if (!mine) continue;
    if (!still(of)) return;
    try {
      const { client_id, section_id, on, marked_at, based_on, marks } = mine;
      await taken(of, mine, await get(api.POST("/api/v1/attendance", { body: { client_id, section_id, on, marked_at, based_on, marks } })));
    } catch (x) {
      const code = x instanceof Failure ? x.code : "unknown";
      await change(of, (q) => markFailed(q, mine.client_id, code));
      if (stopsSending(code)) return;
      onRefused(code);
    }
    queue = await change(of, (q) => q);
  }
}

let sending: Promise<void> | null = null;
let again = false;
async function run() {
  try {
    while (again) {
      again = false;
      try {
        await round();
      } catch (e) {
        // Somebody asked while this one was failing, perhaps already the next person on this phone
        if (!again) throw e;
      }
    }
  } finally {
    sending = null;
  }
}
/** Never two at once. A save that comes while one is running is sent right after it. Fails when there was no internet. */
function send() {
  again = true;
  return (sending ??= run());
}
export const sendWaiting = () => send().catch(() => undefined);
/** In the background a failure is told to the phone, which then comes again sooner. */
export const sendInBackground = send;

/** Sends while the app is open: at the start, when it comes to the front, and every 30 seconds while something waits. */
export function useSending(ready: boolean) {
  const client = useQueryClient();
  const waits = useAttendance().entries.some(isOpen);
  useEffect(() => {
    onTaken = (e, version) => freshen(client, e, version);
    onRefused = (code) => {
      for (const queryKey of [["attendance"], ["classes"]]) void client.invalidateQueries({ queryKey });
      if (code === "module_off") void client.invalidateQueries({ queryKey: ["me"] });
    };
  }, [client]);
  useEffect(() => {
    if (!ready) return;
    void sendWaiting();
    const front = AppState.addEventListener("change", (state) => { if (state === "active") void sendWaiting(); });
    return () => front.remove();
  }, [ready]);
  useEffect(() => {
    if (!ready || !waits) return;
    const timer = setInterval(() => { if (AppState.currentState === "active") void sendWaiting(); }, 30_000);
    return () => clearInterval(timer);
  }, [ready, waits]);
}

async function freshen(client: QueryClient, e: Entry, version: number) {
  const queryKey = ["attendance", "section", e.section_id, e.on];
  // An answer that is on its way now would bring back what was there before the save
  await client.cancelQueries({ queryKey });
  const by = client.getQueryData<Me | null>(["me"])?.name ?? "";
  client.setQueryData<ShownRegister>(queryKey, (r) => r && !isOlder({ version }, r) ? afterSave(r, e, version, by) : r);
  void client.invalidateQueries({ queryKey: ["attendance"] });
}
