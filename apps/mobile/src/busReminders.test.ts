import { afterEach, beforeEach, expect, test, vi } from "vitest";

const state = vi.hoisted(() => ({
  ended: 0,
  fetched: vi.fn(),
  answer: undefined as Promise<void> | undefined,
  enabled: null as string | null,
  rows: [] as { trip_id: number; bus_name: string; direction: string; at: string }[],
  pending: [] as { identifier: string; content: { title?: string; body?: string; data?: Record<string, unknown> } }[],
  visible: [] as { request: { identifier: string; content: { data?: Record<string, unknown> } } }[],
  schedule: vi.fn(), cancel: vi.fn(), dismiss: vi.fn(),
}));
vi.mock("./api", () => ({
  login: { get ended() { return state.ended; } },
  api: { GET: async () => { state.fetched(); await state.answer; return { data: state.rows, response: new Response(null, { status: 200 }) }; } },
}));
vi.mock("./i18n", () => ({}));
vi.mock("i18next", () => ({ default: { t: (key: string) => key } }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => state.enabled,
  setItemAsync: async (_: string, value: string) => { state.enabled = value; },
  deleteItemAsync: async () => { state.enabled = null; },
}));
vi.mock("expo-notifications", () => ({
  SchedulableTriggerInputTypes: { DATE: "date" },
  getAllScheduledNotificationsAsync: async () => state.pending,
  getPresentedNotificationsAsync: async () => state.visible,
  scheduleNotificationAsync: async (request: typeof state.pending[number]) => {
    state.schedule(request); state.pending.push(request); return request.identifier;
  },
  cancelScheduledNotificationAsync: async (id: string) => {
    state.cancel(id); state.pending = state.pending.filter((row) => row.identifier !== id);
  },
  dismissNotificationAsync: async (id: string) => { state.dismiss(id); },
}));
import { forgetBusReminders, forgetTripReminder, syncBusReminders } from "./busReminders";

beforeEach(async () => {
  await forgetBusReminders();
  state.pending = []; state.visible = []; state.rows = [];
  state.ended = 0;
  state.answer = undefined;
  vi.clearAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2027, 0, 1, 4));
});
afterEach(() => vi.restoreAllMocks());
const upcoming = (trip_id = 7) => ({
  trip_id, bus_name: "Bus", direction: "PICKUP", at: new Date(Date.now() + 60_000).toISOString(),
});
test("repeated sync schedules once and a changed plan cancels the old reminder", async () => {
  state.rows = [upcoming()];
  await syncBusReminders(true);
  await syncBusReminders(true);
  expect(state.schedule).toHaveBeenCalledTimes(1);
  state.rows = [];
  await syncBusReminders(true);
  expect(state.pending).toEqual([]);
  expect(state.cancel).toHaveBeenCalledTimes(1);
});
test("logout removes queued and displayed bus alerts while preserving other schedules", async () => {
  state.rows = [upcoming()];
  await syncBusReminders(true);
  const reminder = state.pending[0]!;
  state.visible = [{ request: reminder }];
  state.pending.push({ identifier: "other", content: { title: "School" } });
  await forgetBusReminders();
  expect(state.pending.map((row) => row.identifier)).toEqual(["other"]);
  expect(state.dismiss).toHaveBeenCalledWith(reminder.identifier);
  expect(state.enabled).toBeNull();
});
test("starting a trip removes its reminder for today", async () => {
  state.rows = [upcoming()];
  await syncBusReminders(true);
  await forgetTripReminder(7);
  expect(state.pending).toEqual([]);
});


test("a response arriving after logout schedules nothing", async () => {
  let resolve!: () => void;
  state.answer = new Promise<void>((done) => { resolve = done; });
  state.rows = [upcoming()];
  const pending = syncBusReminders(true);
  await vi.waitFor(() => expect(state.fetched).toHaveBeenCalled());
  await forgetBusReminders();
  state.ended++;
  resolve();
  await pending;
  expect(state.schedule).not.toHaveBeenCalled();
  expect(state.pending).toEqual([]);
});

test("a due alarm survives delayed delivery and is not recreated after delivery", async () => {
  const at = Date.now();
  state.rows = [upcoming()];
  await syncBusReminders(true);
  vi.spyOn(Date, "now").mockReturnValue(at + 90_000);
  state.pending[0]!.content.body = "A reminder in the previous language";
  await syncBusReminders(true);
  expect(state.cancel).not.toHaveBeenCalled();
  expect(state.schedule).toHaveBeenCalledTimes(1);
  expect(state.pending).toHaveLength(1);
  state.pending = [];
  await syncBusReminders(true);
  expect(state.schedule).toHaveBeenCalledTimes(1);
});


test("changing reminder text before its due time preserves the original alarm", async () => {
  state.rows = [upcoming()];
  await syncBusReminders(true);
  state.pending[0]!.content.body = "A reminder in the previous language";
  await syncBusReminders(true);
  expect(state.cancel).not.toHaveBeenCalled();
  expect(state.schedule).toHaveBeenCalledTimes(1);
  expect(state.pending).toHaveLength(1);
});
