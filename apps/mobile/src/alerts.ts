import { Failure, aboutOf, get } from "@vidya/shared";
import * as BackgroundTask from "expo-background-task";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import * as TaskManager from "expo-task-manager";
import i18n from "i18next";
import { api, login } from "./api";
import { forgetClass, sendInBackground } from "./attendance";
import { ALERT_CHANNEL, forgetBusReminders, syncBusReminders } from "./busReminders";
import "./i18n";

const TASK = "messages";
const SHOWN = "last_alert";

Notifications.setNotificationHandler({
  handleNotification: () => Promise.resolve({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

/** The newest messages. New ones also appear on the phone like any other notification, each only once. */
export async function loadInbox() {
  const { ended } = login;
  const inbox = await get(api.GET("/api/v1/me/notifications"));
  const last = Number(await SecureStore.getItemAsync(SHOWN));
  // The messages of the last person, who has logged out while they were on their way
  if (ended !== login.ended) throw new Failure("signed_out");
  const fresh = inbox.rows.filter((r) => !r.read_at && r.id > last);
  if (fresh.length) {
    await SecureStore.setItemAsync(SHOWN, String(fresh[0]!.id));
    // After a long time away three are enough, the rest is in the app
    for (const r of fresh.slice(0, 3).reverse())
      await Notifications.scheduleNotificationAsync({ identifier: String(r.id), content: { title: r.title, body: r.body, data: { about: aboutOf(r) } }, trigger: { channelId: ALERT_CHANNEL } });
  }
  return inbox;
}

// shortcut: the phone looks about every 15 minutes while the app is closed, use Firebase push when messages must arrive at once
TaskManager.defineTask(TASK, async () => {
  try {
    // Logged out by the school, perhaps because a child is no longer in this login: its messages go too
    const work = (await login.ready()) ? [loadInbox(), sendInBackground(), syncBusReminders()] : [forgetAlerts(), forgetClass()];
    // Neither stops the other
    const done = await Promise.allSettled(work);
    return done.every((x) => x.status === "fulfilled") ? BackgroundTask.BackgroundTaskResult.Success : BackgroundTask.BackgroundTaskResult.Failed;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

/** Asks the person once, after login. */
export async function startAlerts() {
  await Notifications.setNotificationChannelAsync(ALERT_CHANNEL, { name: i18n.t("notify.channel"), importance: Notifications.AndroidImportance.HIGH });
  await Notifications.requestPermissionsAsync();
  await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: 15 });
}

/** The next person on this phone must not see the messages of the last one. */
export async function forgetAlerts() {
  Notifications.clearLastNotificationResponse();
  await Promise.all([
    forgetBusReminders(),
    Notifications.dismissAllNotificationsAsync(),
    SecureStore.deleteItemAsync(SHOWN),
  ]);
}
