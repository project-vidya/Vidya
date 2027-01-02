import { get } from "@vidya/shared";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { AppState, Platform } from "react-native";
import { api, createPushInstallation, login } from "./api";
import { pushMode, pushSyncQueue } from "./pushLifecycle";

const INSTALLATION = "push_installation";
const mode = pushMode(Platform.OS, Constants.expoConfig?.extra?.push);
const sync = pushSyncQueue(() => login.ended);

/** Uses the Android native token only in a build with a matching Firebase configuration. */
export function syncPush(rotated?: Notifications.DevicePushToken) {
  return sync(async (current) => {
    if (!mode || !login.token) return;
    const permissions = await Notifications.getPermissionsAsync();
    let installation = await SecureStore.getItemAsync(INSTALLATION);
    if (!current()) return;
    if (!permissions.granted) {
      if (installation) await get(api.DELETE("/api/v1/me/push-device", { body: { installation } }));
      return;
    }
    if (!installation) {
      installation = await createPushInstallation();
      if (!current()) return;
      await SecureStore.setItemAsync(INSTALLATION, installation);
    }
    const token = mode === "fcm" ? rotated ?? await Notifications.getDevicePushTokenAsync() : null;
    if (!current() || (token && (token.type !== "android" || typeof token.data !== "string"))) return;
    await get(api.PUT("/api/v1/me/push-device", {
      body: { installation, provider: mode, token: token?.data ?? undefined },
    }));
  });
}

/** Permission changes are picked up on return from settings. The token listener supplies rotations. */
export function watchPush() {
  if (!mode) return;
  const appState = AppState.addEventListener("change", (state) => {
    if (state === "active") void syncPush().catch(() => undefined);
  });
  const token = mode === "fcm" && Notifications.addPushTokenListener((rotated) => {
    void syncPush(rotated).catch(() => undefined);
  });
  return () => {
    appState.remove();
    if (token) token.remove();
  };
}
