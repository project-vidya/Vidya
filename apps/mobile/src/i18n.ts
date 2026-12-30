import { textSettings } from "@vidya/shared";
import * as SecureStore from "expo-secure-store";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";

const KEY = "language";
if (i18n.isInitialized) {
  // Only while the app gets its code from a computer: a text was changed there, and this file ran again
  for (const [l, { translation }] of Object.entries(textSettings.resources)) i18n.addResourceBundle(l, "translation", translation, true, true);
  void i18n.changeLanguage(i18n.language);
} else void i18n.use(initReactI18next).init({ ...textSettings, lng: SecureStore.getItem(KEY) ?? "en" });

export function setLanguage(l: string) {
  SecureStore.setItem(KEY, l);
  void i18n.changeLanguage(l);
}
