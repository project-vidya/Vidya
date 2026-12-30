import { reloadAppAsync } from "expo";
import * as SecureStore from "expo-secure-store";
import { computerUrl } from "./computerUrl";

/** The app for testing: it asks for the address of the computer on which Vidya runs. No other app has that page. */
export const testApp = process.env.EXPO_PUBLIC_TEST_APP === "1";
const KEY = "computer";
const LAST = "computer_last";
const typed = testApp ? SecureStore.getItem(KEY) : null;
/** The test app does not know yet where its server is. */
export const askComputer = testApp && !typed;
/** What was typed the last time, to change only the end of it. */
export const lastComputer = () => SecureStore.getItem(LAST) ?? "";

/** Without an address of its own the phone reaches the server on your computer through the cable or Wireless debugging (adb reverse) */
export const server = process.env.EXPO_PUBLIC_API_URL ?? (typed && computerUrl(typed)) ?? "http://127.0.0.1:8900";

/** False: no Vidya answers there. The app starts again with the new address. */
export async function tryComputer(address: string): Promise<boolean> {
  const url = computerUrl(address);
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 8_000);
  const there = !!url && (await fetch(`${url}/api/v1/health`, { signal: stop.signal }).then((r) => r.ok, () => false));
  clearTimeout(timer);
  if (!there) return false;
  await SecureStore.setItemAsync(KEY, address);
  await SecureStore.setItemAsync(LAST, address);
  await reloadAppAsync();
  return true;
}

/** Back to the page with the address. Who is logged in stays so: often only the router has given the computer another address. */
export async function forgetComputer() {
  await SecureStore.deleteItemAsync(KEY);
  await reloadAppAsync();
}
