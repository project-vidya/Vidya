import built from "@school/school.json";
import { get, type Schema } from "@vidya/shared";
import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";
import { api } from "./api";

/** What the app shows of a school, also before login. */
export type School = Pick<Schema["Brand"], "code" | "name" | "name_hi" | "primary_color" | "logo">;

/** The one app for all schools: people type the code of their school once. In a school's own app the school is built in. */
export const shared = built.code === null;
export const app = built;

const KEY = "school";
const only = ({ code, name, name_hi, primary_color, logo }: School): School => ({ code, name, name_hi, primary_color, logo });
function kept(): School | null {
  if (built.code !== null) return { code: built.code, name: built.name, name_hi: built.name_hi, primary_color: built.color };
  try {
    return JSON.parse(SecureStore.getItem(KEY) ?? "null") as School | null;
  } catch {
    // Not readable any more: ask for the code again
    return null;
  }
}
let now = kept();
const heard = new Set<() => void>();

/** The school that the phone knows, or `null` in the shared app before the first code. */
export const useSchool = () => useSyncExternalStore((on) => { heard.add(on); return () => heard.delete(on); }, () => now);

/** Also called with every answer about the own account, so a new logo or colour arrives by itself. */
export function keepSchool(next: School | null) {
  if (!shared) return;
  const text = next && JSON.stringify(only(next));
  if (text === (now && JSON.stringify(now))) return;
  now = next && only(next);
  // Without a store the code is asked again at the next start
  void (text ? SecureStore.setItemAsync(KEY, text) : SecureStore.deleteItemAsync(KEY)).catch(() => undefined);
  heard.forEach((on) => on());
}

export const findSchool = (code: string) => get(api.GET("/api/v1/schools/{code}/branding", { params: { path: { code } } }));
