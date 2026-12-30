import { Login, get, type Keep, type Schema, type paths } from "@vidya/shared";
import * as SecureStore from "expo-secure-store";
import createClient from "openapi-fetch";
import { Platform } from "react-native";
import { onlySchool } from "./school";

// The phone reaches the server on your computer through the cable or Wireless debugging (adb reverse)
export const server = process.env.EXPO_PUBLIC_API_URL ?? "http://127.0.0.1:8900";
const KEY = "refresh_token";

export const stored: Keep = {
  load: () => SecureStore.getItemAsync(KEY),
  save: (t) => (t ? SecureStore.setItemAsync(KEY, t) : SecureStore.deleteItemAsync(KEY)),
};
export const login = new Login(`${server}/api/v1/auth`, stored);
export const api = createClient<paths>({ baseUrl: server, fetch: login.fetch });

/** The server knows this phone by it. Stays when somebody logs out, or the parents get a message about a new phone each time. */
const PHONE = "phone";
/** Asked for and kept before the first login: when the answer to a login is lost, the next try still comes from the same phone. */
async function thisPhone() {
  const kept = await SecureStore.getItemAsync(PHONE);
  if (kept) return kept;
  const { phone } = await get(api.POST("/api/v1/auth/phone"));
  await SecureStore.setItemAsync(PHONE, phone);
  return phone;
}
/** Which kind of phone, for that message. Never anything that only this one phone has. */
const phoneName = () =>
  Platform.OS === "android" ? `${Platform.constants.Brand} ${Platform.constants.Model}` : Platform.OS === "ios" && Platform.isPad ? "iPad" : "iPhone";

/** `student_id` only after the answer `student_id_needed`. */
export async function studentLogin(code: string, student_id?: string) {
  const body = { code, school_code: onlySchool, student_id, phone: await thisPhone(), phone_name: phoneName() };
  await login.start(await get(api.POST("/api/v1/auth/student-login", { body })));
}
export type { Schema };
export type Me = Schema["Me"];
