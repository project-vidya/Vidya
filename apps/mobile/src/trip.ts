import { Failure, get } from "@vidya/shared";
import * as Location from "expo-location";
import * as SecureStore from "expo-secure-store";
import * as TaskManager from "expo-task-manager";
import i18n from "i18next";
import { api, login } from "./api";
import { forgetTripReminder } from "./busReminders";
import { c } from "./colors";
import "./i18n";

const TASK = "bus";
const TRIP = "bus_trip";
/** Often enough for a bus that moves on the map, and little work for the battery */
const EVERY = 10_000;
/** After these the server takes no more places: the hours are over, or the trip or login has ended */
const OVER = ["bus_outside_hours", "bus_not_started", "not_found", "forbidden", "signed_out"];

const path = (id: string | number) => ({ params: { path: { id: Number(id) } } });

// Runs with the screen off too. A place that does not get through is skipped: the next one is newer anyway
TaskManager.defineTask<{ locations?: Location.LocationObject[] }>(TASK, async ({ data }) => {
  const id = await SecureStore.getItemAsync(TRIP);
  if (!id) return stopSending();
  const now = data?.locations?.at(-1)?.coords;
  if (!now) return;
  try {
    if (!(await login.ready())) return;
    await get(api.POST("/api/v1/me/bus-trips/{id}/place", { ...path(id), body: { lat: now.latitude, lng: now.longitude } }));
  } catch (e) {
    if (!(e instanceof Failure)) return;
    // The school has no buses in its app now. The server still has the last place, and forgets it only on Stop
    if (e.code === "module_off") await endTrip().catch(() => undefined);
    else if (OVER.includes(e.code)) await stopSending();
  }
});

/** The phone forgets the trip and switches its location off. */
export async function stopSending() {
  await SecureStore.deleteItemAsync(TRIP);
  if (await Location.hasStartedLocationUpdatesAsync(TASK)) await Location.stopLocationUpdatesAsync(TASK);
}

/** `false`: the person did not allow location, or GPS is off. Then nothing was started. */
export async function startTrip(id: number) {
  const allowed = (await Location.requestForegroundPermissionsAsync()).granted;
  if (!allowed || !(await Location.hasServicesEnabledAsync())) return false;
  await get(api.POST("/api/v1/me/bus-trips/{id}/start", path(id)));
  void forgetTripReminder(id).catch(() => undefined);
  await SecureStore.setItemAsync(TRIP, String(id));
  try {
    await Location.startLocationUpdatesAsync(TASK, {
      accuracy: Location.Accuracy.High, timeInterval: EVERY, distanceInterval: 0,
      showsBackgroundLocationIndicator: true, pausesUpdatesAutomatically: false,
      // The driver always sees that the phone sends its place
      foregroundService: { notificationTitle: i18n.t("bus.running"), notificationBody: i18n.t("bus.runningText"), notificationColor: c.ink },
    });
  } catch (e) {
    await endTrip();
    throw e;
  }
  return true;
}

/** Without internet the phone still stops. The server ends the trip at the end of the hours. */
export async function endTrip() {
  const id = await SecureStore.getItemAsync(TRIP);
  await stopSending();
  if (id) {
    void forgetTripReminder(Number(id)).catch(() => undefined);
    await get(api.POST("/api/v1/me/bus-trips/{id}/stop", path(id)));
  }
}

/** The trip this phone is sending now */
export async function sendingTrip() {
  const id = await SecureStore.getItemAsync(TRIP);
  return id && (await Location.hasStartedLocationUpdatesAsync(TASK)) ? Number(id) : null;
}
