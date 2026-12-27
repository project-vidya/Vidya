import { Login, type Keep, type Schema, type paths } from "@vidya/shared";
import * as SecureStore from "expo-secure-store";
import createClient from "openapi-fetch";

// The phone reaches the server on your computer through the cable or Wireless debugging (adb reverse)
const server = process.env.EXPO_PUBLIC_API_URL ?? "http://127.0.0.1:8900";
const KEY = "refresh_token";

export const stored: Keep = {
  load: () => SecureStore.getItemAsync(KEY),
  save: (t) => (t ? SecureStore.setItemAsync(KEY, t) : SecureStore.deleteItemAsync(KEY)),
};
export const login = new Login(`${server}/api/v1/auth`, stored);
export const api = createClient<paths>({ baseUrl: server, fetch: login.fetch });
export type { Schema };
export type Me = Schema["Me"];
