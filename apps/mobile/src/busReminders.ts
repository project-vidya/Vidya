import { Failure, get, indiaDay } from "@vidya/shared";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import i18n from "i18next";
import { api, login, type Schema } from "./api";
import "./i18n";

export const ALERT_CHANNEL = "school";
const ENABLED = "bus_reminders_enabled";
const PREFIX = "bus-start:";

/** Native operations must finish in order when the app and the background task sync together. */
let changes = Promise.resolve();
let revision = 0;
function change(work: () => Promise<void>) {
  const done = changes.then(work);
  changes = done.catch(() => undefined);
  return done;
}

export const isBusReminder = (id: string) => id.startsWith(PREFIX);

function reminderRequest(row: Schema["BusReminder"], at: number) {
  const busTrip = row.trip_id;
  return {
    identifier: `${PREFIX}${busTrip}:${at}`,
    content: {
      title: i18n.t("bus.reminder"),
      body: i18n.t("bus.reminderText", { bus: row.bus_name, direction: i18n.t(`bus.${row.direction}`) }),
      data: { busTrip, at },
    },
    trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, channelId: ALERT_CHANNEL, date: at },
  };
}

/** A background sync uses the driver eligibility last seen while the app was open. */
export async function syncBusReminders(enabled?: boolean) {
  if (enabled === false) return forgetBusReminders();
  const { ended } = login;
  if (enabled) {
    await change(async () => {
      if (ended === login.ended && !(await SecureStore.getItemAsync(ENABLED))) {
        await SecureStore.setItemAsync(ENABLED, "1");
      }
    });
  } else if (!(await SecureStore.getItemAsync(ENABLED))) return;
  if (ended !== login.ended) return;

  const version = ++revision;
  let rows: Schema["BusReminder"][];
  try {
    rows = await get(api.GET("/api/v1/me/bus-reminders"));
  } catch (e) {
    if (!(e instanceof Failure) || !["module_off", "forbidden", "signed_out"].includes(e.code)) throw e;
    rows = [];
  }
  await change(async () => {
    if (ended !== login.ended || version !== revision) return;
    // The server retains an unstarted trip through its tracking window. Keep an existing
    // inexact alarm after its due time; it may still be waiting for Android delivery.
    const wanted = new Map(rows.flatMap((row) => {
      const at = Date.parse(row.at);
      if (!Number.isFinite(at)) return [];
      const request = reminderRequest(row, at);
      return [[request.identifier, request] as const];
    }));
    for (const old of await Notifications.getAllScheduledNotificationsAsync()) {
      if (!isBusReminder(old.identifier)) continue;
      const next = wanted.get(old.identifier);
      const alreadyDue = next && next.trigger.date <= Date.now();
      if (next && (alreadyDue || (next.content.title === old.content.title && next.content.body === old.content.body))) {
        wanted.delete(old.identifier);
      } else await Notifications.cancelScheduledNotificationAsync(old.identifier);
    }
    for (const next of wanted.values()) {
      if (ended !== login.ended || version !== revision) break;
      if (next.trigger.date > Date.now()) await Notifications.scheduleNotificationAsync(next);
    }
  });
}

async function removeBusReminders(match: (r: Notifications.NotificationRequest) => boolean) {
  const pending = await Notifications.getAllScheduledNotificationsAsync();
  await Promise.all(pending.filter(match).map((r) => Notifications.cancelScheduledNotificationAsync(r.identifier)));
  const presented = await Notifications.getPresentedNotificationsAsync();
  await Promise.all(presented.map((n) => n.request).filter(match).map((r) => Notifications.dismissNotificationAsync(r.identifier)));
}

/** Starting or stopping through this phone clears the reminder for this run. Later days stay scheduled. */
export function forgetTripReminder(tripId: number) {
  ++revision;
  const today = indiaDay(Date.now());
  return change(() => removeBusReminders(({ identifier, content }) =>
    isBusReminder(identifier) && content.data?.busTrip === tripId &&
    typeof content.data.at === "number" && indiaDay(content.data.at) === today,
  ));
}

/** Neither queued nor visible reminders belong to the next login. */
export function forgetBusReminders() {
  ++revision;
  return change(async () => {
    await Promise.all([
      SecureStore.deleteItemAsync(ENABLED),
      removeBusReminders((r) => isBusReminder(r.identifier)),
    ]);
  });
}
