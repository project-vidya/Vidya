import type { Mark, Schema } from "@vidya/shared";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

/** What stays when the app is closed: the sealed store. And the work that the phone starts by itself. */
const phone = vi.hoisted(() => ({ store: new Map<string, string>(), tasks: {} as Record<string, () => Promise<unknown>>, ids: 0 }));
vi.mock("expo-secure-store", () => {
  const { store } = phone;
  // A little later, like a real one, so that things can come in between
  const later = <T>(work: () => T) => new Promise<T>((ok) => setTimeout(() => ok(work()), 0));
  return {
    getItem: (k: string) => store.get(k) ?? null,
    getItemAsync: (k: string) => later(() => store.get(k) ?? null),
    setItemAsync: (k: string, v: string) => later(() => void store.set(k, v)),
    deleteItemAsync: (k: string) => later(() => void store.delete(k)),
  };
});
vi.mock("expo", () => ({ uuid: { v4: () => `save-${++phone.ids}` } }));
vi.mock("expo-task-manager", () => ({ defineTask: (name: string, work: () => Promise<unknown>) => void (phone.tasks[name] = work) }));
vi.mock("expo-background-task", () => ({ BackgroundTaskResult: { Success: "success", Failed: "failed" } }));
vi.mock("expo-notifications", () => ({ setNotificationHandler: () => {}, dismissAllNotificationsAsync: () => Promise.resolve() }));
vi.mock("react-native", () => ({ AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) }, Platform: { OS: "android" } }));
// Without a screen: what a page would see now
vi.mock("react", async (real) => ({ ...(await real<object>()), useSyncExternalStore: (_: unknown, now: () => unknown) => now() }));
vi.mock("./i18n", () => ({}));
vi.mock("./trip", () => ({ endTrip: () => Promise.resolve(), stopSending: () => Promise.resolve() }));
vi.mock("./ui", () => ({}));
vi.mock("./school", () => ({}));
vi.mock("./server", () => ({ server: "http://127.0.0.1:8900" }));

// ---- The server. It takes a save once for each client_id, and only on top of the newest version

type Save = Schema["SaveRegister"];
type Marks = Record<number, Mark | null>;
const RAVI = 7, MEERA = 8, PARENT = 9;
const NAMES: Record<number, string> = { 1: "Asha", 2: "Vikram" };
let server: {
  online: boolean;
  /** The next answers to a save get lost, after the server has taken it */
  loses: boolean;
  /** Says no to every save, with this code */
  no: string | null;
  sections: number[];
  /** Days without school */
  closed: string[];
  /** Children with approved leave */
  away: number[];
  /** Whom the school lets mark classes */
  marks: number[];
  /** Waits here before it takes a request whose path ends like this */
  hold: { path: string; until: Promise<void> } | null;
  asked: string[];
  posts: Save[];
  /** What stood in the store of the phone when each of them arrived */
  stored: string[][];
  taken: Map<string, number>;
  registers: Map<string, { version: number; marks: Marks }>;
  messages: string[];
  refresh: Map<string, number>;
  access: Map<string, number>;
  tokens: number;
};
let clock: number;
const DAY = 86_400_000;
const india = () => new Date(clock + 330 * 60_000).toISOString().slice(0, 10);
/** Time goes on for the server and for the phone, however wrong its clock is */
function pass(ms: number) {
  clock += ms;
  vi.setSystemTime(Date.now() + ms);
}
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status });
const no = (status: number, code: string) => json(status, { code });
function session(user: number): Schema["Session"] {
  const n = ++server.tokens;
  server.refresh.set(`r${n}`, user);
  server.access.set(`a${n}`, user);
  return { access_token: `a${n}`, refresh_token: `r${n}`, must_change_password: false };
}
const me = (id: number) => ({
  id, name: id === RAVI ? "Ravi" : "Somebody", modules: ["ATTENDANCE"], roles: [id === PARENT ? "PARENT" : "TEACHER"], must_change_password: false,
  rights: server.marks.includes(id) ? [{ permission: "MARK_ATTENDANCE", scope: "OWN_CLASS" }] : [],
});
const last = (section: number, on: string) => server.registers.get(`${section}:${on}`);
const saved = { at: "2026-12-28T04:00:00Z", by: "Ravi", corrected: false };

function take(b: Save) {
  const before = server.taken.get(b.client_id);
  if (before) return json(200, { version: before, left_out: [] });
  if (server.no) return no(422, server.no);
  const old = last(b.section_id, b.on);
  if (!server.sections.includes(b.section_id)) return no(404, "not_found");
  if (!old && server.closed.includes(b.on)) return no(422, "school_closed");
  if (!old && Date.parse(india()) - Date.parse(b.on) > 7 * DAY) return no(422, "day_too_old");
  if ((b.based_on ?? null) !== (old?.version ?? null)) return no(409, "attendance_changed");
  const version = server.taken.size + 100;
  const instead = b.marks.filter((x) => x.mark === "ABSENT" && server.away.includes(x.id)).map((x) => x.id);
  const taken = b.marks.map((x) => ({ id: x.id, mark: instead.includes(x.id) ? "LEAVE" as const : x.mark ?? null }));
  const marks = Object.fromEntries(taken.map((x) => [x.id, x.mark]));
  for (const x of taken) {
    if (x.mark === "ABSENT" && old?.marks[x.id] !== "ABSENT") server.messages.push(`${NAMES[x.id]} is absent`);
    if (x.mark !== "ABSENT" && old?.marks[x.id] === "ABSENT") server.messages.push(`${NAMES[x.id]} is corrected`);
  }
  server.taken.set(b.client_id, version);
  server.registers.set(`${b.section_id}:${b.on}`, { version, marks });
  return json(200, { version, left_out: [], leave_instead: instead });
}

async function answer(r: Request): Promise<Response> {
  const url = new URL(r.url);
  const path = url.pathname.replace("/api/v1", "");
  if (server.hold && path.endsWith(server.hold.path)) await server.hold.until;
  if (!server.online) throw new TypeError("Network request failed");
  server.asked.push(`${r.method} ${path}`);
  if (path === "/health") return new Response(null, { status: 200 });
  if (path === "/auth/logout") return new Response(null, { status: 204 });
  if (path === "/auth/refresh") {
    const { refresh_token } = (await r.json()) as { refresh_token: string };
    const user = server.refresh.get(refresh_token);
    server.refresh.delete(refresh_token);
    return user ? json(200, session(user)) : no(401, "signed_out");
  }
  const user = server.access.get(r.headers.get("authorization")?.replace("Bearer ", "") ?? "");
  if (!user) return no(401, "signed_out");
  if (path === "/me") return json(200, me(user));
  if (path === "/me/notifications") return json(200, { rows: [] });
  const now = new Date(clock).toISOString();
  if (r.method === "POST") {
    const body = (await r.json()) as Save;
    server.posts.push(body);
    server.stored.push(states(user));
    const done = take(body);
    if (server.loses) throw new TypeError("Network request failed");
    return done;
  }
  const on = url.searchParams.get("on") ?? india();
  const rest = (section: number) => (server.closed.includes(on) && !last(section, on) ? { may: "NO", closed: { title: "Holi", title_hi: "होली" } } : { may: "SAVE" });
  if (path === "/attendance") {
    const sections = server.sections.map((section_id) => ({ section_id, class_name: String(section_id), section_name: "A", saved: last(section_id, on) ? saved : null, without: 0, counts: {}, ...rest(section_id) }));
    return json(200, { now, today: india(), on, year_starts_on: "2026-04-01", sections });
  }
  const section_id = Number(path.split("/").at(-1));
  if (!server.sections.includes(section_id)) return no(404, "not_found");
  const there = last(section_id, on);
  const students = Object.entries(NAMES).map(([id, name]) => ({ id: Number(id), student_id: id, name, roll_no: Number(id), mark: there?.marks[Number(id)] ?? null }));
  return json(200, { now, today: india(), section_id, class_name: String(section_id), section_name: "A", on, version: there?.version ?? null, saved: there ? saved : null, students, ...rest(section_id) });
}

/** Requests wait until `go` is called. */
function hold(path: string) {
  let go = () => {};
  server.hold = { path, until: new Promise<void>((ok) => { go = ok; }) };
  return () => { server.hold = null; go(); };
}

// ---- The app

/** Started new: nothing is in memory, only what the store has. */
async function start() {
  vi.resetModules();
  const [a, { login }, s] = [await import("./attendance"), await import("./api"), await import("./session")];
  await import("./alerts");
  let forgotten: Promise<unknown> = Promise.resolve();
  // As the provider in `session.tsx` does it
  login.onEnd = () => void (forgotten = a.forgetClass());
  return {
    ...a, login, startSession: s.startSession,
    async enter(user: number) {
      await login.start(session(user));
      return s.startSession(false);
    },
    async leave() {
      await s.logout();
      await forgotten;
    },
    forgotten: () => forgotten,
    seen: () => a.useAttendance(),
  };
}
type App = Awaited<ReturnType<typeof start>>;
/** Logged in, with the lists on the phone */
async function ready(user = RAVI) {
  const app = await start();
  await app.enter(user);
  await lists(app);
  return app;
}
async function lists(app: App) {
  await app.loadDay(app.today());
  for (const id of server.sections) await app.loadRegister(id, app.today());
}
const save = (app: App, marks: Marks, more: { section_id?: number; on?: string; based_on?: number | null } = {}) => app.saveRegister({
  section_id: 5, label: "5-A", on: app.today(), based_on: null, marks: Object.entries(marks).map(([id, mark]) => ({ id: Number(id), mark })), ...more,
});
/** The internet is gone, and the phone has noticed it */
async function saveOffline(app: App, marks: Marks) {
  server.online = false;
  await save(app, marks);
  await app.sendWaiting();
}
type Waiting = { client_id: string; section_id: number; state: string; code?: string; marks: { id: number; mark: Mark | null }[] };
const queue = (user = RAVI) => JSON.parse(phone.store.get(`attendance_out_${user}`) ?? "[]") as Waiting[];
const states = (user = RAVI) => queue(user).map((e) => e.state);
const everything = () => [...phone.store].join("\n");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  clock = Date.parse("2026-12-28T04:00:00Z");
  vi.setSystemTime(clock);
  phone.store.clear();
  phone.tasks = {};
  phone.ids = 0;
  server = {
    online: true, loses: false, no: null, sections: [5], closed: [], away: [], marks: [RAVI, MEERA], hold: null, asked: [], posts: [], stored: [], taken: new Map(), registers: new Map(), messages: [],
    refresh: new Map(), access: new Map(), tokens: 0,
  };
  vi.stubGlobal("fetch", (r: Request | string, init?: RequestInit) => answer(typeof r === "string" ? new Request(r, { ...init, signal: null }) : r));
});
afterEach(() => { vi.useRealTimers(); });

// ---- Sending

test("a save is in the store before anything is sent, and marked as tried before it leaves", async () => {
  const app = await ready();
  const health = hold("/health");
  await save(app, { 1: "ABSENT", 2: "PRESENT" });
  await vi.waitFor(() => expect(states()).toEqual(["waiting"]));
  health();
  await app.sendWaiting();
  expect([server.posts.map((x) => x.client_id), server.stored]).toEqual([["save-1"], [["tried"]]]);
  expect([queue(), app.seen().entries]).toEqual([[], []]);
  expect(app.seen().sent).toHaveProperty("5:2026-12-28");
  expect(app.keptRegister(5, "2026-12-28")).toMatchObject({ version: 100, saved: { by: "Ravi" } });
});

test("marked without internet and corrected without internet: only the last one is sent, once, and no parent gets a wrong message", async () => {
  // Opened online, so the phone still has a token when the internet goes away
  const app = await ready();
  server.online = false;
  await save(app, { 1: "ABSENT", 2: "PRESENT" });
  await app.sendWaiting();
  expect(states()).toEqual(["waiting"]);
  await save(app, { 1: "PRESENT", 2: "PRESENT" });
  await app.sendWaiting();
  expect(queue()).toMatchObject([{ client_id: "save-2", state: "waiting" }]);

  server.online = true;
  await app.sendWaiting();
  await app.sendWaiting();
  expect(server.posts.map((x) => x.client_id)).toEqual(["save-2"]);
  expect([server.messages, queue()]).toEqual([[], []]);
});

test("the server is asked once in a round whether it is there", async () => {
  server.sections = [5, 6, 7];
  const app = await ready();
  server.online = false;
  for (const section_id of server.sections) await save(app, { 1: "PRESENT" }, { section_id });
  await app.sendWaiting();
  server.online = true;
  server.asked = [];
  await app.sendWaiting();
  expect(server.posts.map((x) => x.section_id)).toEqual([5, 6, 7]);
  expect(server.asked.filter((x) => x === "GET /health")).toHaveLength(1);
  // Nothing waits: nobody is asked
  server.asked = [];
  await app.sendWaiting();
  expect(server.asked).toEqual([]);
});

test("the answer got lost: sent again as the same save, it counts once, and a correction goes after it", async () => {
  const app = await ready();
  server.loses = true;
  await save(app, { 1: "ABSENT" });
  await app.sendWaiting();
  expect(states()).toEqual(["tried"]);
  await save(app, { 1: "LATE" });
  await app.sendWaiting();
  expect(states()).toEqual(["tried", "waiting"]);

  server.loses = false;
  await app.sendWaiting();
  expect(new Set(server.posts.slice(0, -1).map((x) => x.client_id))).toEqual(new Set(["save-1"]));
  expect(server.posts.at(-1)).toMatchObject({ client_id: "save-2", based_on: 100 });
  expect([server.taken.size, server.messages, queue()]).toEqual([2, ["Asha is absent", "Asha is corrected"], []]);
});

test("sent as absent without internet although on leave: the phone takes the leave over, and keeps the note until it is seen", async () => {
  const app = await ready();
  server.away = [1];
  await saveOffline(app, { 1: "ABSENT", 2: "PRESENT" });
  server.online = true;
  await app.sendWaiting();
  expect(queue()).toMatchObject([{ state: "left_out", left_out: [], leave_instead: [1], marks: [] }]);
  expect(app.keptRegister(5, app.today())!.students.map((x) => [x.mark, x.on_leave])).toEqual([["LEAVE", true], ["PRESENT", undefined]]);
  expect([server.messages, JSON.stringify(queue()).includes("Asha")]).toEqual([[], false]);
});

test("a save made while one is being sent goes after it, with its version", async () => {
  const app = await ready();
  const go = hold("/attendance");
  await save(app, { 1: "PRESENT" });
  await vi.waitFor(() => expect(states()).toEqual(["tried"]));
  await save(app, { 1: "ABSENT" });
  expect(states()).toEqual(["tried", "waiting"]);
  go();
  await app.sendWaiting();
  expect(server.posts.map((x) => [x.client_id, x.based_on])).toEqual([["save-1", null], ["save-2", 100]]);
  expect([last(5, "2026-12-28")?.marks, queue()]).toEqual([{ 1: "ABSENT" }, []]);
});

test("a correction made while the server is being looked for takes the place of the first one", async () => {
  const app = await ready();
  const go = hold("/health");
  await save(app, { 1: "ABSENT" });
  await save(app, { 1: "PRESENT" });
  go();
  await app.sendWaiting();
  expect(server.posts.map((x) => x.client_id)).toEqual(["save-2"]);
  expect(server.messages).toEqual([]);
});

test("the app is killed while a save is on its way: the next start sends the same one again", async () => {
  const app = await ready();
  hold("/attendance");
  await save(app, { 1: "ABSENT" });
  await vi.waitFor(() => expect(states()).toEqual(["tried"]));
  server.hold = null;
  const next = await start();
  await next.startSession(false);
  await next.sendWaiting();
  expect(server.posts.map((x) => x.client_id)).toEqual(["save-1"]);
  expect([server.messages, queue()]).toEqual([["Asha is absent"], []]);
});

// ---- Refused

test("what was refused stays, also after a restart, and is not sent again", async () => {
  const app = await ready();
  server.registers.set("5:2026-12-28", { version: 50, marks: { 1: "PRESENT" } });
  await save(app, { 1: "ABSENT" });
  await app.sendWaiting();
  expect(queue()).toMatchObject([{ state: "refused", code: "attendance_changed", marks: [{ id: 1, mark: "ABSENT" }] }]);

  const next = await start();
  await next.startSession(false);
  await next.sendWaiting();
  expect(next.seen().entries).toMatchObject([{ client_id: "save-1", state: "refused" }]);
  expect(server.posts).toHaveLength(1);
  await next.removeEntry("save-1");
  expect([queue(), next.seen().entries]).toEqual([[], []]);
});

test("nothing is deleted silently: after weeks the server says no, and the teacher sees it", async () => {
  const app = await ready();
  await saveOffline(app, { 1: "ABSENT" });
  pass(40 * DAY);
  server.online = true;
  await app.sendWaiting();
  expect(server.posts).toHaveLength(1);
  expect(app.seen().entries).toMatchObject([{ state: "refused", code: "day_too_old", marks: [{ id: 1, mark: "ABSENT" }] }]);
});

test("names of a class that was taken away stay as long as something here needs them", async () => {
  server.sections = [5, 6];
  const app = await ready();
  await saveOffline(app, { 1: "ABSENT" });
  server.online = true;
  server.sections = [];
  await app.sendWaiting();
  expect(queue()).toMatchObject([{ state: "refused", code: "not_found" }]);
  await app.loadDay(app.today());
  expect(app.keptNames(5, [1]).map((x) => x.name)).toEqual(["Asha"]);
  expect(phone.store.has("attendance_section_6")).toBe(false);

  const next = await start();
  await next.startSession(false);
  await next.loadDay(next.today());
  expect(next.keptNames(5, [1]).map((x) => x.name)).toEqual(["Asha"]);
  await next.removeEntry("save-1");
  await next.loadDay(next.today());
  expect(next.keptNames(5, [1])).toEqual([]);
  expect(everything()).not.toContain("Asha");
});

test("whoever may not mark any more keeps only the names of what was refused, until the login ends", async () => {
  server.sections = [5, 6];
  const app = await ready();
  server.no = "module_off";
  await save(app, { 1: "ABSENT" });
  await app.sendWaiting();
  server.marks = [];
  await app.startSession(true);
  expect(app.keptNames(5, [1]).map((x) => x.name)).toEqual(["Asha"]);
  expect([...phone.store.keys()].filter((k) => k.startsWith("attendance")).sort()).toEqual(["attendance_index", "attendance_out_7", "attendance_section_5", "attendance_user"]);
  const next = await start();
  await next.startSession(false);
  expect(next.keptNames(5, [1]).map((x) => x.name)).toEqual(["Asha"]);
  await next.leave();
  expect(everything()).not.toContain("Asha");
  expect(states()).toEqual(["refused"]);
});

// ---- Whose it is

test("logging out deletes names, list, clock and login, and keeps what waits", async () => {
  vi.setSystemTime(clock - DAY);
  const app = await ready();
  expect([...phone.store.keys()]).toEqual(expect.arrayContaining(["attendance_section_5", "attendance_day", "attendance_index", "attendance_clock", "attendance_me", "attendance_user", "refresh_token"]));
  await saveOffline(app, { 1: "ABSENT" });
  expect(queue()[0]).not.toHaveProperty("name");
  await app.leave();
  expect([...phone.store.keys()]).toEqual(["attendance_out_7"]);
  expect(everything()).not.toMatch(/Asha|Vikram|Ravi/);
  expect(app.seen()).toEqual({ entries: [], sent: {}, error: 0 });
  expect([app.keptDay(app.today()), app.keptRegister(5, app.today()), app.keptNames(5, [1])]).toEqual([undefined, undefined, []]);
});

test("another person neither sees nor sends it, and it goes out when the first one is back", async () => {
  const app = await ready();
  await saveOffline(app, { 1: "ABSENT" });
  await app.leave();
  server.online = true;

  await app.enter(MEERA);
  await app.sendWaiting();
  expect([app.seen().entries, server.posts]).toEqual([[], []]);
  // The same in an app that was started new, and in the background
  const next = await start();
  await next.startSession(false);
  await next.sendWaiting();
  await phone.tasks.messages!();
  expect([next.seen().entries, server.posts, states()]).toEqual([[], [], ["waiting"]]);
  await next.leave();

  await next.enter(RAVI);
  expect(next.seen().entries).toHaveLength(1);
  await next.sendWaiting();
  expect([server.posts.map((x) => x.client_id), queue()]).toEqual([["save-1"], []]);
});

test("somebody logs out while a save is being sent: it counts, and no name comes back", async () => {
  const app = await ready();
  const go = hold("/attendance");
  await save(app, { 1: "ABSENT" });
  await vi.waitFor(() => expect(states()).toEqual(["tried"]));
  await app.leave();
  go();
  await app.sendWaiting();
  await vi.waitFor(() => expect(queue()).toEqual([]));
  expect(server.taken.size).toBe(1);
  expect(everything()).not.toMatch(/Asha|Ravi/);
  expect(app.seen()).toEqual({ entries: [], sent: {}, error: 0 });
});

test("the school ends the login while a save is being sent: it stays, and goes out as the same one after the next login", async () => {
  const app = await ready();
  const go = hold("/attendance");
  await save(app, { 1: "ABSENT" });
  await vi.waitFor(() => expect(states()).toEqual(["tried"]));
  server.access.clear();
  server.refresh.clear();
  go();
  await app.sendWaiting();
  await app.forgotten();
  expect([server.posts, states(), phone.store.has("refresh_token")]).toEqual([[], ["tried"], false]);
  expect(everything()).not.toContain("Asha");
  await app.enter(RAVI);
  await app.sendWaiting();
  expect([server.posts.map((x) => x.client_id), queue()]).toEqual([["save-1"], []]);
});

test("a late answer about the last person is not taken for the next one", async () => {
  const app = await ready();
  const go = hold("/me");
  const late = app.startSession(true).catch((e: unknown) => e);
  await vi.waitFor(() => expect(server.access.size).toBe(1));
  await app.leave();
  server.hold = null;
  await app.enter(MEERA);
  go();
  expect(await late).toMatchObject({ code: "signed_out" });
  await saveOffline(app, { 1: "ABSENT" });
  expect([states(RAVI), states(MEERA)]).toEqual([[], ["waiting"]]);
  expect(everything()).not.toContain("Ravi");
});

test("a round of the last person that breaks off does not stop the one of the next", async () => {
  const app = await ready();
  await saveOffline(app, { 1: "ABSENT" });
  await app.leave();
  server.online = true;
  await app.enter(MEERA);
  let fail = () => {};
  const stuck = new Promise<void>((_, no) => { fail = () => no(new TypeError("Network request failed")); });
  server.hold = { path: "/health", until: stuck };
  await save(app, { 1: "PRESENT" }, { section_id: 5 });
  await vi.waitFor(() => expect(states(MEERA)).toEqual(["waiting"]));
  await app.leave();
  await app.enter(RAVI);
  const sending = app.sendWaiting();
  server.hold = null;
  fail();
  await sending;
  expect(server.posts.map((x) => x.client_id)).toEqual(["save-1"]);
  expect([states(RAVI), states(MEERA)]).toEqual([[], ["waiting"]]);
});

// ---- Starting

test("the phone starts only the work in the background: it knows whose it is and sends", async () => {
  const app = await ready();
  await saveOffline(app, { 1: "ABSENT" });
  await start();
  // The phone is told, and comes again sooner
  expect(await phone.tasks.messages!()).toBe("failed");
  expect(states()).toEqual(["waiting"]);
  server.online = true;
  expect(await phone.tasks.messages!()).toBe("success");
  expect([server.posts.map((x) => x.client_id), queue()]).toEqual([["save-1"], []]);
  // What the phone keeps has the new marks too
  const next = await start();
  server.online = false;
  await next.startSession(false);
  expect(next.keptRegister(5, next.today())?.students.map((x) => x.mark)).toEqual(["ABSENT", null]);
});

test("in the background after the school has ended the login: the names go, what waits stays", async () => {
  const app = await ready();
  await saveOffline(app, { 1: "ABSENT" });
  await start();
  server.online = true;
  server.refresh.clear();
  await phone.tasks.messages!();
  expect([...phone.store.keys()]).toEqual(["attendance_out_7"]);
  expect(server.posts).toEqual([]);
});

test("without internet the app opens for one who marks classes", async () => {
  await ready();
  server.online = false;
  const app = await start();
  expect(await app.startSession(false)).toMatchObject({ id: RAVI, kept: true });
  expect(app.keptDay(app.today())?.sections).toMatchObject([{ section_id: 5 }]);
  expect(await app.loadRegister(5, app.today())).toMatchObject({ kept: true, students: [{ name: "Asha" }, { name: "Vikram" }] });
  await save(app, { 1: "ABSENT" });
  await app.sendWaiting();
  expect(states()).toEqual(["waiting"]);
  // It is there again: the same start goes on with the server
  server.online = true;
  expect(await app.startSession(true)).not.toHaveProperty("kept");
  await app.sendWaiting();
  expect(server.posts).toHaveLength(1);
});

test("without internet it does not open for a parent, nor for somebody who has logged out", async () => {
  const app = await start();
  await app.enter(PARENT);
  server.online = false;
  const next = await start();
  await expect(next.startSession(false)).rejects.toMatchObject({ code: "offline" });
  expect(everything()).not.toContain("Somebody");

  server.online = true;
  const other = await ready();
  server.online = false;
  await other.leave();
  expect(await (await start()).startSession(false)).toBeNull();
});

test("a login that the school has ended does not open with what the phone kept", async () => {
  await ready();
  server.refresh.clear();
  const app = await start();
  expect(await app.startSession(false)).toBeNull();
  expect(everything()).not.toMatch(/Asha|Ravi/);
});

// ---- Which day it is

test("midnight on a phone whose clock is two days behind", async () => {
  clock = Date.parse("2026-12-28T18:00:00Z");
  vi.setSystemTime(clock - 2 * DAY);
  const app = await ready();
  await save(app, { 1: "ABSENT" });
  await app.sendWaiting();
  // 11:30 at night in India
  expect([app.today(), server.posts[0]!.on, server.posts[0]!.marked_at]).toEqual(["2026-12-28", "2026-12-28", "2026-12-28T18:00:00.000Z"]);
  pass(29 * 60_000);
  expect(app.today()).toBe("2026-12-28");

  // Opened without internet after midnight: it still knows how wrong its clock is, and nobody is marked yet
  pass(2 * 60_000);
  server.online = false;
  const next = await start();
  await next.startSession(false);
  expect(next.today()).toBe("2026-12-29");
  expect(next.keptRegister(5, "2026-12-28")).toBeUndefined();
  expect(next.keptRegister(5, "2026-12-29")).toMatchObject({ version: null, saved: null, may: "SAVE", students: [{ name: "Asha", mark: null }, { name: "Vikram", mark: null }] });
  await save(next, { 1: "PRESENT", 2: "PRESENT" });
  server.online = true;
  await next.sendWaiting();
  expect(server.posts[1]).toMatchObject({ on: "2026-12-29", based_on: null });
  expect(last(5, "2026-12-28")?.marks).toEqual({ 1: "ABSENT" });
});

// ---- Days without school

test("without internet a holiday is known when the list of the day is, and ends with the day", async () => {
  let app = await ready();
  pass(DAY);
  server.closed = ["2026-12-29"];
  // Only the list: nobody opens a class on this day
  await app.loadDay(app.today());
  server.online = false;
  app = await start();
  await app.startSession(false);
  expect(app.keptRegister(5, "2026-12-29")).toMatchObject({ may: "NO", closed: { title: "Holi" }, saved: null });
  expect(app.keptDay("2026-12-29")?.sections).toMatchObject([{ may: "NO", closed: { title: "Holi" }, saved: null }]);
  pass(DAY);
  expect(app.keptRegister(5, "2026-12-30")).toMatchObject({ may: "SAVE", closed: null });
  expect(app.keptDay("2026-12-30")?.sections).toMatchObject([{ may: "SAVE", closed: null }]);
});

test("a class that is seen for the first time on a day without school is there without internet on the next", async () => {
  server.closed = ["2026-12-28"];
  let app = await ready();
  await app.loadRegister(5, app.today());
  server.online = false;
  app = await start();
  await app.startSession(false);
  pass(DAY);
  expect(app.keptRegister(5, "2026-12-29")).toMatchObject({ may: "SAVE", closed: null, students: [{ id: 1 }, { id: 2 }] });
});

test("marked without internet on a holiday the phone did not know: refused once, and the teacher sees it", async () => {
  const app = await ready();
  await saveOffline(app, { 1: "ABSENT" });
  server.closed = ["2026-12-28"];
  server.online = true;
  await app.sendWaiting();
  await app.sendWaiting();
  expect(queue()).toMatchObject([{ state: "refused", code: "school_closed" }]);
  expect([server.posts.length, server.messages]).toEqual([1, []]);
});
